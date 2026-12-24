/**
 * The Substrat platform's OpenID Connect **relying party** — shared by the
 * platform apps (console, dashboard) so the security-critical verifier is written
 * once, not copied per app.
 *
 * It authenticates against the configured OIDC issuer. The kernel keeps authorization
 * (roles/grants/tenancy). This package verifies the caller's `sub`, `email` and
 * `email_verified` claims in the ID token or through UserInfo under OIDC Core §5.4.
 *
 * Standard Authorization-Code + PKCE, discovery-driven so nothing but the issuer
 * URL is wired in: endpoints and signing keys come from
 * `{issuer}/.well-known/openid-configuration`. Confidential client (server-side
 * code exchange with the client secret), and the ID token is signature-verified
 * against the issuer JWKS.
 *
 * Stateless: no KV, no D1. The short-lived PKCE/state/nonce rides a signed "flow"
 * cookie; the session is a signed JWT cookie. Both are HMAC-signed with
 * `SESSION_SECRET`. workerd-safe — Web Crypto + `jose` only, no `node:*`.
 *
 * Config is entirely runtime (secrets), never checked in:
 *   OIDC_ISSUER · OIDC_CLIENT_ID · OIDC_CLIENT_SECRET · SESSION_SECRET
 */
import { SignJWT, jwtVerify, decodeJwt } from 'jose';
import type { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { discoverIssuer as discover, isAllowedEndpoint, sameIssuer, type Discovery } from './discovery.js';
import { jwksFor } from './jwks.js';

export { discoverIssuer, type Discovery as OidcDiscovery } from './discovery.js';
export { verifyLogoutToken, LogoutTokenRefused, type LogoutToken } from './logout-token.js';
export {
  identifyEmail,
  emailRefusalOf,
  emailRefusalMessage,
  type EmailIdentity,
  type EmailIdentityEnv,
  type EmailRefusal,
} from './email-identity.js';

export interface OidcEnv {
  /** The issuer URL for this environment, e.g. https://auth.substrat.net. */
  OIDC_ISSUER: string;
  OIDC_CLIENT_ID: string;
  /** Secret (wrangler secret put OIDC_CLIENT_SECRET). */
  OIDC_CLIENT_SECRET: string;
  /** Secret (wrangler secret put SESSION_SECRET) — signs the flow + session cookies. */
  SESSION_SECRET: string;
  /** If set, the redirect origin is forced to this (else derived from the request). */
  BASE_URL?: string;
  /**
   * A second issuer, reached only by asking for it (`/api/auth/login?idp=alt`) — to try a
   * new issuer before it is the default, and to keep one that does not live on this
   * platform for the day the default is down. All three or none: a half-set trio is
   * "not configured", never a login against a guessed client. The redirect URI is the
   * same for both, so register this app's callback at the alternate issuer too.
   */
  OIDC_ALT_ISSUER?: string;
  OIDC_ALT_CLIENT_ID?: string;
  /** Secret (wrangler secret put OIDC_ALT_CLIENT_SECRET). */
  OIDC_ALT_CLIENT_SECRET?: string;
  /**
   * How the client secret reaches the issuer's token endpoint: `post` (in the form body,
   * the default and what this package has always done) or `basic` (an `Authorization:
   * Basic` header, RFC 6749 §2.3.1). An issuer holds this per CLIENT, as registered, and
   * refuses the other one — Better Auth's provider answers `invalid_client: client
   * registered for client_secret_basic cannot use client_secret_post` — so it is a setting
   * of the client you registered, not something discovery can say. Anything else is refused
   * at login rather than guessed.
   */
  OIDC_TOKEN_AUTH?: string;
  /** `OIDC_TOKEN_AUTH`, for the alternate issuer's client. */
  OIDC_ALT_TOKEN_AUTH?: string;
}

/** The two ways a client secret is presented; see `OidcEnv.OIDC_TOKEN_AUTH`. */
export type TokenAuth = 'post' | 'basic';

/** `OIDC_TOKEN_AUTH` as the method it names. Unset is `post`; an unknown value throws. */
export function tokenAuthOf(env: Pick<OidcEnv, 'OIDC_TOKEN_AUTH'>): TokenAuth {
  const v = env.OIDC_TOKEN_AUTH;
  if (v === undefined || v === '' || v === 'post') return 'post';
  if (v === 'basic') return 'basic';
  throw new Error(`OIDC_TOKEN_AUTH must be 'basic' or 'post', not '${v}'`);
}

/** The one value `idp` may take; anything else means the default issuer. */
export type Idp = 'alt';

/** `idp` as a query value: `'alt'` exactly, else `undefined` (the default issuer). */
export function idpOf(value: string | null | undefined): Idp | undefined {
  return value === 'alt' ? 'alt' : undefined;
}

/**
 * The env a login against `idp` runs on: the same env with the issuer and client swapped
 * for the alternate trio. `null` for `'alt'` when the trio is not all set — the caller
 * refuses, because falling back to the default issuer would sign the person in somewhere
 * they did not ask to be.
 */
export function envForIdp<B extends OidcEnv>(env: B, idp: Idp | undefined): B | null {
  if (idp !== 'alt') return env;
  const { OIDC_ALT_ISSUER: issuer, OIDC_ALT_CLIENT_ID: id, OIDC_ALT_CLIENT_SECRET: secret } = env;
  if (!issuer || !id || !secret) return null;
  return { ...env, OIDC_ISSUER: issuer, OIDC_CLIENT_ID: id, OIDC_CLIENT_SECRET: secret, OIDC_TOKEN_AUTH: env.OIDC_ALT_TOKEN_AUTH };
}

export interface SessionUser {
  id: string;
  email?: string;
  name?: string;
  /**
   * The issuer's `email_verified` claim about `email`, carried through the session
   * unchanged — **three states, not two**. `true` and `false` are the issuer asserting
   * something; `undefined` is the issuer saying nothing, which is what an IdP that never
   * emits the claim looks like, and what every session minted before this field existed
   * looks like for the rest of its seven days.
   *
   * `identifyEmail` (./email-identity.ts) is what reads it: an address identifies someone
   * only when this is `true`, and `undefined` is refused like `false` (#1359).
   */
  emailVerified?: boolean;
}


export const SESSION_COOKIE = 'sb_session';
export const FLOW_COOKIE = 'sb_oidc_flow';
/**
 * The ID token from the login round-trip, kept ONLY to be handed back to the issuer as
 * `id_token_hint` on a federated logout (below). Its own cookie rather than a claim in
 * the session, and scoped to the logout path, so it rides exactly one request in the
 * session's life instead of every one — a hint is not a credential this app ever reads.
 */
export const LOGOUT_HINT_COOKIE = 'sb_oidc_idt';
/** Path the hint cookie is scoped to — must match wherever the logout route is mounted. */
export const LOGOUT_PATH = '/api/auth/logout';
/**
 * Where the issuer sends the browser back after a federated logout that has a `returnTo`.
 * Issuers match `post_logout_redirect_uri` EXACTLY against the client's allowed logout
 * URLs, so a `returnTo` that varies per request (`/invite/<token>`) can never be one of
 * them. The issuer is therefore always given this one fixed URL, and the path the person
 * was heading for waits in `LOGOUT_RETURN_COOKIE` until they arrive here.
 */
export const LOGGED_OUT_PATH = '/api/auth/logged-out';
/** The same-origin path to resume at after the issuer's logout round-trip. */
export const LOGOUT_RETURN_COOKIE = 'sb_oidc_return';
/** Long enough for the issuer's confirmation page when there is no `id_token_hint`. */
export const LOGOUT_RETURN_MAXAGE = 60 * 10;
/**
 * Set by the logout route, cleared by the callback: somebody signed out here a moment ago.
 * While it stands, a sign-in that names no `prompt` of its own asks the issuer for one
 * (`beginLogin`'s `signedOut`), because a session further up (the issuer's after a local
 * logout, Google's or GitHub's behind it after a federated one) would otherwise sign the same
 * person straight back in, and the sign-out would look like it never happened.
 *
 * The one cookie here a page may read: an app that starts sign-in by itself when nobody is
 * signed in has to know not to. It says nothing about who was signed in. A cookie rather than
 * a query string, because the issuer matches the post-logout URL exactly.
 */
export const SIGNED_OUT_COOKIE = 'sb_signed_out';
export const SIGNED_OUT_MAXAGE = 60 * 10;
/** Session lifetime; the flow (login round-trip) is deliberately short. */
export const SESSION_MAXAGE = 60 * 60 * 24 * 7; // 7 days
export const FLOW_MAXAGE = 60 * 10; // 10 minutes
/**
 * How long the optional UserInfo enrichment may take before the login proceeds without
 * it. This call sits inside the user's redirect, so the ceiling is what a person will
 * wait, not what a background job would — deliberately far below the connectors' 15–30s.
 */
export const USERINFO_TIMEOUT_MS = 5_000;

const enc = new TextEncoder();

const b64url = (bytes: ArrayBuffer | Uint8Array): string => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const byte of b) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const randomB64url = (n = 32): string => b64url(crypto.getRandomValues(new Uint8Array(n)));

async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
}

const signingKey = (env: OidcEnv): Uint8Array => enc.encode(env.SESSION_SECRET);
const redirectUri = (env: OidcEnv, origin: string): string =>
  `${(env.BASE_URL ?? origin).replace(/\/$/, '')}/api/auth/callback`;

/** Does the issuer's discovery document list `value` in `prompt_values_supported`? */
function promptSupported(d: Discovery, value: string): boolean {
  return Array.isArray(d.prompt_values_supported) && d.prompt_values_supported.includes(value);
}

/**
 * The `prompt` a `/api/auth/login` link may forward: the values `beginLogin` knows, and nothing
 * else. `create` is still held to the issuer's discovery there.
 */
export function forwardedPrompt(value: string | null | undefined): 'login' | 'select_account' | 'create' | undefined {
  return value === 'login' || value === 'select_account' || value === 'create' ? value : undefined;
}

/**
 * The `prompt` for a sign-in that follows a sign-out: the account chooser, or `login` from an
 * issuer that lists its values and does not list that one. An issuer listing neither is asked for
 * nothing, since OIDC Core lets it refuse a value it does not support.
 */
function promptAfterSignOut(d: Discovery): 'select_account' | 'login' | undefined {
  if (!Array.isArray(d.prompt_values_supported)) return 'select_account';
  return (['select_account', 'login'] as const).find((value) => promptSupported(d, value));
}

/**
 * Does a callback leave `SIGNED_OUT_COOKIE` standing? Only when the person backed out
 * (`access_denied`): the next attempt should ask again. A sign-in that finished is past it, and
 * any other failure may be the issuer refusing the very prompt the marker adds, which would
 * refuse every retry the same way until the cookie lapsed.
 */
export function keepsSignedOutMarker(callback: URL): boolean {
  return callback.searchParams.get('error') === 'access_denied';
}

/**
 * Begin login: the authorize-endpoint URL to redirect to, and the signed flow
 * cookie value that carries PKCE verifier + state + nonce across the round-trip.
 */
export async function beginLogin(
  env: OidcEnv,
  origin: string,
  opts: {
    returnTo?: string;
    loginHint?: string;
    screenHint?: string;
    /**
     * `create` (OpenID Connect Prompt Create 1.0) asks for the sign-up screen, as an invite link
     * does (#3345). It is sent only to an issuer whose discovery lists it in
     * `prompt_values_supported`: OIDC Core lets an issuer refuse a value it does not support, and
     * an invitee answered `invalid_request` never gets in. `screen_hint=signup` goes with it either
     * way, which asks the same of an issuer that reads that instead and is ignored by the rest.
     */
    prompt?: 'login' | 'select_account' | 'create';
    /**
     * This sign-in follows a sign-out (`SIGNED_OUT_COOKIE`). With no `prompt` of the caller's own
     * the issuer is asked which account, so a session it or its upstream still holds does not
     * answer for the person.
     */
    signedOut?: boolean;
    idp?: Idp;
    /**
     * Also ask for a refresh token (`offline_access`), for a caller that keeps one server-side
     * to act for the person after this request (#3161). No `prompt=consent` is added: OIDC
     * Core §11 asks for it "unless other conditions for processing the request permitting
     * offline access to the requested resources are in place", and they are — the platform
     * registers these clients first-party, consent-skipping, at the team auth-server. Adding it
     * would show a consent screen at every sign-in. The caller's own `prompt` is sent as given.
     */
    offlineAccess?: boolean;
  } = {},
): Promise<{ location: string; flow: string }> {
  const issuerEnv = envForIdp(env, opts.idp);
  if (!issuerEnv) throw new Error('alternate issuer is not configured');
  const d = await discover(issuerEnv.OIDC_ISSUER);
  const verifier = randomB64url(32);
  const state = randomB64url(16);
  const nonce = randomB64url(16);
  // `rt` (an already-validated same-origin path) rides the signed, short-lived flow
  // cookie so the callback can send the browser back where login began.
  const claims: Record<string, unknown> = { v: verifier, s: state, n: nonce };
  if (opts.returnTo) claims.rt = opts.returnTo;
  // Which issuer this round is against rides the signed cookie, so the callback verifies
  // the token against the issuer the person was sent to and a query string cannot move it.
  if (opts.idp) claims.i = opts.idp;
  const flow = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${FLOW_MAXAGE}s`)
    .sign(signingKey(env));

  const u = new URL(d.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', issuerEnv.OIDC_CLIENT_ID);
  u.searchParams.set('redirect_uri', redirectUri(env, origin));
  u.searchParams.set('scope', opts.offlineAccess ? 'openid email profile offline_access' : 'openid email profile');
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('code_challenge', await pkceChallenge(verifier));
  u.searchParams.set('code_challenge_method', 'S256');
  // Optional UX hints (ignored by IdPs that don't
  // support them): `login_hint` prefills the email field (e.g. from an invite), and
  // `screen_hint=signup` opens the sign-up view for a first-time invitee.
  if (opts.loginHint) u.searchParams.set('login_hint', opts.loginHint);
  const screenHint = opts.screenHint ?? (opts.prompt === 'create' ? 'signup' : undefined);
  if (screenHint) u.searchParams.set('screen_hint', screenHint);
  // `prompt=login` forces re-authentication even when the IdP holds a live SSO
  // session — the "sign in as a different account" escape hatch (the IdP session
  // otherwise silently re-authenticates the old user, and no typed email can win).
  const prompt = opts.prompt ?? (opts.signedOut ? promptAfterSignOut(d) : undefined);
  if (prompt && (prompt !== 'create' || promptSupported(d, 'create'))) u.searchParams.set('prompt', prompt);
  return { location: u.toString(), flow };
}

/**
 * Complete login: verify state against the flow cookie, exchange the code for
 * tokens, verify the ID token (signature via JWKS, plus issuer/audience/nonce),
 * and return the user + a signed session cookie value. The optional UserInfo
 * deadline defaults to USERINFO_TIMEOUT_MS.
 *
 * `refreshToken` is returned whenever the issuer sent one. With `keepRefreshToken`, and only
 * when one came back, the session is also given a random `sid` (returned beside it): the key
 * the caller keeps the refresh token under, server-side. The token itself never goes into the
 * session, which is a cookie the browser holds.
 *
 * The ID token's own `sid`, the session at the issuer, goes into the session under another name
 * (`issuerSid` on `verifySessionEnvelope`): it is how a logout token says which session ended.
 */
/**
 * Why a sign-in did not complete, as a code a page may put in words (#4640). The issuer's own
 * `error` is passed on only when it is one of the OIDC codes below; any other value, and every
 * failure of ours after the issuer answered, is `failed`. A missing, expired or mismatched flow is
 * `invalid_state`. The issuer's `error_description` is never carried: it is text another party
 * wrote, and a page has no reason to show it.
 */
export type LoginErrorCode =
  | 'access_denied'
  | 'login_required'
  | 'consent_required'
  | 'interaction_required'
  | 'account_selection_required'
  | 'temporarily_unavailable'
  | 'invalid_state'
  | 'failed';

const ISSUER_ERROR_CODES: ReadonlySet<string> = new Set<LoginErrorCode>([
  'access_denied',
  'login_required',
  'consent_required',
  'interaction_required',
  'account_selection_required',
  'temporarily_unavailable',
]);

/**
 * A sign-in that did not complete. `returnTo` is the page the flow began on, read from the flow
 * cookie we signed, and only when the callback's `state` is that flow's: a callback somebody
 * crafted cannot choose where the browser lands. Its `message` is for the logs only.
 */
export class LoginError extends Error {
  constructor(
    readonly code: LoginErrorCode,
    message: string,
    readonly returnTo?: string,
  ) {
    super(message);
    this.name = 'LoginError';
  }
}

/**
 * Where a failed sign-in sends the browser: the flow's own page when `LoginError` knows it, `/`
 * otherwise, with `auth_error=<code>` added, and `error=auth` beside it for a page that reads the
 * older marker. A hash stays last, so a hash-routed page keeps its screen. Same-origin only.
 */
export function failedLoginPath(err: unknown): string {
  const code: LoginErrorCode = err instanceof LoginError ? err.code : 'failed';
  const base = (err instanceof LoginError && safePath(err.returnTo)) || '/';
  const u = new URL(base, 'http://same-origin.invalid');
  u.searchParams.set('error', 'auth');
  u.searchParams.set('auth_error', code);
  return safePath(u.pathname + u.search + u.hash) ?? `/?error=auth&auth_error=${code}`;
}

export async function completeLogin(
  baseEnv: OidcEnv,
  origin: string,
  url: URL,
  flowCookie: string | undefined,
  options: { userInfoTimeoutMs?: number; keepRefreshToken?: boolean } = {},
): Promise<{ user: SessionUser; session: string; returnTo?: string; idToken: string; refreshToken?: string; sid?: string }> {
  const oauthError = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  let flow: { v: string; s: string; n: string; rt?: string; i?: string } | undefined;
  if (flowCookie) {
    try {
      flow = (await jwtVerify(flowCookie, signingKey(baseEnv))).payload as unknown as typeof flow;
    } catch {
      flow = undefined;
    }
  }
  // The flow's page, only for the flow this callback answers.
  const back = flow && state && flow.s === state && typeof flow.rt === 'string' ? flow.rt : undefined;

  if (oauthError) {
    const reason: LoginErrorCode = ISSUER_ERROR_CODES.has(oauthError) ? (oauthError as LoginErrorCode) : 'failed';
    throw new LoginError(reason, `authorization error: ${oauthError}`, back);
  }
  if (!code || !state) throw new LoginError('invalid_state', 'missing code or state');
  if (!flowCookie) throw new LoginError('invalid_state', 'missing login flow cookie');
  if (!flow) throw new LoginError('invalid_state', 'invalid or expired login flow');
  if (flow.s !== state) throw new LoginError('invalid_state', 'state mismatch');
  try {
    return await finishLogin(baseEnv, origin, code, flow, options);
  } catch (err) {
    if (err instanceof LoginError) throw err;
    throw new LoginError('failed', err instanceof Error ? err.message : String(err), back);
  }
}

/** The half of `completeLogin` after the flow is ours: the code exchange and the ID token. */
async function finishLogin(
  baseEnv: OidcEnv,
  origin: string,
  code: string,
  flow: { v: string; s: string; n: string; rt?: string; i?: string },
  options: { userInfoTimeoutMs?: number; keepRefreshToken?: boolean },
): Promise<{ user: SessionUser; session: string; returnTo?: string; idToken: string; refreshToken?: string; sid?: string }> {
  const env = envForIdp(baseEnv, idpOf(flow.i));
  if (!env) throw new Error('alternate issuer is not configured');

  const d = await discover(env.OIDC_ISSUER);
  // The code, the PKCE verifier and the client secret go to this URL: https (or plaintext
  // loopback, only for a loopback dev issuer), and never through a redirect. It is NOT
  // required to share the issuer's origin: real providers serve the token endpoint from
  // another host than their issuer.
  if (!isAllowedEndpoint(env.OIDC_ISSUER, d.token_endpoint)) throw new Error('token endpoint is not https');
  const basic = tokenAuthOf(env) === 'basic';
  const res = await fetch(d.token_endpoint, {
    redirect: 'manual',
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      // RFC 6749 §2.3.1: the id and the secret are form-urlencoded FIRST, then joined and
      // base64'd — a secret with a `:` or a `%` in it is not the bytes it looks like.
      ...(basic
        ? {
            authorization: `Basic ${btoa(`${encodeURIComponent(env.OIDC_CLIENT_ID)}:${encodeURIComponent(env.OIDC_CLIENT_SECRET)}`)}`,
          }
        : {}),
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(env, origin),
      client_id: env.OIDC_CLIENT_ID,
      // Never both: an issuer may refuse a request that presents the secret twice.
      ...(basic ? {} : { client_secret: env.OIDC_CLIENT_SECRET }),
      code_verifier: flow.v,
    }),
  });
  if (!res.ok) {
    // Surface the authority's own error body — this is the non-2xx path, so it is an
    // error payload, never the token response, and nothing secret leaks. Capped and
    // logged server-side (Workers Logs) only; the browser still gets the opaque redirect.
    const detail = await res.text().catch(() => '');
    throw new Error(`token exchange failed (${res.status})${detail ? `: ${detail.slice(0, 300)}` : ''}`);
  }
  const tokens = (await res.json()) as { id_token?: string; access_token?: string; refresh_token?: unknown };
  if (!tokens.id_token) throw new Error('no id_token in token response');

  const { payload } = await jwtVerify(tokens.id_token, jwksFor(d), {
    issuer: d.issuer,
    audience: env.OIDC_CLIENT_ID,
  });
  if (payload.nonce !== flow.n) throw new Error('nonce mismatch');

  const user = await withUserInfo(d, userFromClaims(payload), tokens.access_token, options.userInfoTimeoutMs ?? USERINFO_TIMEOUT_MS);
  const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0 ? tokens.refresh_token : undefined;
  const sid = options.keepRefreshToken && refreshToken ? randomB64url(32) : undefined;
  const session = await mintSession(env, user, SESSION_MAXAGE, sid, nonEmptyString(payload['sid']));
  // The verified ID token travels back out so the caller can keep it for logout. It is
  // returned rather than stored here because this function is stateless — the CLI login
  // broker calls it too, and holds no cookies.
  return {
    user,
    session,
    returnTo: typeof flow.rt === 'string' ? flow.rt : undefined,
    idToken: tokens.id_token,
    ...(refreshToken ? { refreshToken } : {}),
    ...(sid ? { sid } : {}),
  };
}

/**
 * Fill in the profile claims the ID token did not carry, from the UserInfo endpoint.
 *
 * We asked for `scope=openid email profile` and used to read the answer out of the ID
 * token alone. That is only half of where OIDC puts it. **OIDC Core §5.4 routes
 * scope-requested claims to UserInfo whenever an access token is issued** — which the
 * authorization-code flow always does — so a spec-faithful provider hands back an ID
 * token carrying `sub` and the protocol claims, and nothing else. Providers differ here
 * and both readings are correct: some include the profile anyway (Auth0's lineage does,
 * and its compatibility flag says so out loud), some do not.
 *
 * Reading only the ID token therefore silently produced a session with an id and no
 * address, against a provider doing exactly what the spec says. That is worse than it
 * sounds wherever the address is the identifier: a relying party that resolves a local
 * account by e-mail gets no thread to follow, mints something derived from the `sub`
 * instead, and the person lands authenticated and unrecognised — a working login with
 * no access, and no error anywhere to explain it.
 *
 * Five things this is careful about:
 *
 *  - **Only when something is missing.** A provider that already puts the claims in the
 *    ID token costs no extra round trip, and its behaviour is unchanged. Note what that
 *    means for `email_verified`: a missing *flag* does not trigger the call, only a
 *    missing address or name does. Fetching to look for a claim most issuers never emit
 *    would put a round trip inside every login to learn nothing, and `undefined` is
 *    already the honest answer for an issuer that does not assert it.
 *  - **The ID token still wins.** UserInfo fills gaps; it never overwrites a claim that
 *    was signed into the token we already verified.
 *  - **`sub` is verified (OIDC Core §5.3.2).** A UserInfo response whose subject differs
 *    from the ID token's is exactly the substitution the check exists to catch, so it
 *    throws rather than being ignored — every other integrity failure in this flow
 *    (state, nonce, signature) throws too, and the caller renders them all the same way.
 *  - **The flag travels with the address it qualifies.** Whichever response supplied
 *    `email` supplies its `email_verified` too; the two are never taken from opposite
 *    sides, since an unsigned "verified" must not end up vouching for a signed address
 *    it was never about.
 *  - **Transport problems degrade, they do not fail.** No endpoint advertised, no access
 *    token, a non-2xx, unreadable JSON, an endpoint that accepts the connection and then
 *    says nothing: the login stands with what the ID token gave. The ID token is the
 *    authentication; this is enrichment, and enrichment must not be able to lock anyone
 *    out — which is why the call carries a deadline. A `fetch` with no `signal` has no
 *    timeout of its own, so a stalled endpoint would hang the login callback for as long
 *    as the runtime allowed, and the enrichment would lock out exactly the bare-token
 *    users it exists to help.
 */
async function withUserInfo(
  d: Discovery,
  user: SessionUser,
  accessToken: string | undefined,
  timeoutMs: number,
): Promise<SessionUser> {
  if (user.email !== undefined && user.name !== undefined) return user;
  if (!d.userinfo_endpoint || !accessToken) return user;
  // Best effort, and never over plaintext: the bearer would cross the wire in the clear.
  // `d.issuer` is the configured issuer: discovery refuses a document that states another.
  if (!isAllowedEndpoint(d.issuer, d.userinfo_endpoint)) return user;

  let claims: { sub?: unknown; email?: unknown; name?: unknown; email_verified?: unknown };
  try {
    const res = await fetch(d.userinfo_endpoint, {
      redirect: 'manual',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return user;
    claims = (await res.json()) as typeof claims;
  } catch {
    return user;
  }

  // §5.3.2: "The sub Claim in the UserInfo Response MUST be verified to exactly match
  // the sub Claim in the ID Token; if they do not match, the UserInfo Response values
  // MUST NOT be used." Not using them is the floor; refusing the login says it out loud,
  // because a mismatch is never a quirk — it is a response for a different subject.
  if (typeof claims.sub !== 'string' || claims.sub !== user.id) {
    throw new Error('userinfo sub does not match the id_token sub');
  }

  // `email_verified` qualifies an address, so it comes from whichever response the
  // address itself came from — never paired across the two. Taking UserInfo's flag while
  // keeping the ID token's address would let an unsigned "verified" vouch for a different
  // signed address, which is precisely the claim's job to prevent.
  const emailFromUserInfo = user.email === undefined && typeof claims.email === 'string';
  return {
    id: user.id,
    email: user.email ?? (typeof claims.email === 'string' ? claims.email : undefined),
    name: user.name ?? (typeof claims.name === 'string' ? claims.name : undefined),
    emailVerified: emailFromUserInfo ? booleanClaim(claims.email_verified) : user.emailVerified,
  };
}

/**
 * Mint a signed session token for a user — the same HS256/`SESSION_SECRET` token the
 * login callback sets as the `sb_session` cookie, and that `verifySession` accepts.
 * Exported so a non-browser caller (the CLI login broker) can be handed a session to
 * carry as a bearer, rather than a cookie.
 */
export async function mintSession(
  env: OidcEnv,
  user: SessionUser,
  maxAgeSec: number = SESSION_MAXAGE,
  /** The session's id, for one whose refresh token is kept server-side under it (`completeLogin`). */
  sid?: string,
  /** The issuer's session this one was signed in from: the ID token's `sid`. */
  issuerSid?: string,
): Promise<string> {
  // `email_verified` keeps its OIDC spelling in the token so the mint and the read are
  // one function (`userFromClaims` decodes an ID token and a session alike). It is simply
  // absent when the issuer asserted nothing, which is also how every session minted
  // before this field existed reads — indistinguishable, and correctly so.
  return new SignJWT({ ...sessionClaims(user), ...(sid ? { sid } : {}), ...(issuerSid ? { isid: issuerSid } : {}) })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${maxAgeSec}s`)
    .sign(signingKey(env));
}

/**
 * A `SessionUser`'s claims, under their OIDC spellings — everything but `sub`, which a
 * signer sets on its own. The one encoder, so anything that carries a session in a token
 * of its own (the CLI login broker's code) carries every field `userFromClaims` reads.
 */
export function sessionClaims(user: SessionUser): { email?: string; name?: string; email_verified?: boolean } {
  return { email: user.email, name: user.name, email_verified: user.emailVerified };
}

/**
 * The claims a token carries, as a `SessionUser` — and the one decoder for EVERY token
 * this package holds: the issuer's ID token on the way in, and our own session JWT on
 * every request after. That is why `mintSession` signs `email_verified` under its OIDC
 * spelling rather than a local one; the mint and the read stay a single shape, and a
 * claim added here is carried across the session without a second place to update.
 */
export function userFromClaims(payload: {
  sub?: unknown;
  email?: unknown;
  name?: unknown;
  email_verified?: unknown;
}): SessionUser {
  return {
    id: String(payload.sub),
    email: typeof payload.email === 'string' ? payload.email : undefined,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    emailVerified: booleanClaim(payload.email_verified),
  };
}

/**
 * `email_verified` as the three-state value `SessionUser` documents: a boolean when the
 * issuer asserted one, `undefined` when it said nothing.
 *
 * The string forms are read too, and deliberately. OIDC Core types the claim as a boolean,
 * but issuers in the Auth0 lineage have emitted `"true"`/`"false"` — and the difference
 * matters in one direction only: dropping `"false"` would turn an issuer's *negative*
 * assertion into "said nothing", which is the one misreading a later gate would wave
 * through. Anything else (a number, an object, a `"yes"`) stays `undefined`, because a
 * value we cannot read is not an assertion.
 */
function booleanClaim(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

/**
 * PKCE S256: the base64url SHA-256 of a verifier — the value a caller sends as
 * `code_challenge` and the server later recomputes from the verifier to bind an
 * exchange to the client that began it. Exported so the CLI login broker can use the
 * same construction the OIDC flow already uses internally.
 */
export function pkceS256(verifier: string): Promise<string> {
  return pkceChallenge(verifier);
}

/**
 * Sign / verify a short-lived HS256 token with `SESSION_SECRET` — the generic
 * primitive behind the flow cookie and the CLI login `code`. Not a session (no `sub`
 * contract); just a tamper-proof, expiring envelope for a handful of claims.
 */
export function signEphemeral(env: OidcEnv, claims: Record<string, unknown>, maxAgeSec: number): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${maxAgeSec}s`)
    .sign(signingKey(env));
}

export async function verifyEphemeral(env: OidcEnv, token: string): Promise<Record<string, unknown> | null> {
  try {
    return (await jwtVerify(token, signingKey(env))).payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Verify the session cookie value. `null` for no/invalid/expired session. */
export async function verifySession(
  env: OidcEnv,
  token: string | undefined,
): Promise<SessionUser | null> {
  return (await verifySessionEnvelope(env, token))?.user ?? null;
}

/**
 * `verifySession`, plus when the session stops being valid: its `exp`, as ISO 8601.
 *
 * For a caller that holds something open on the session's strength, past the request that
 * proved it: a live-read socket (#938) is told this instant and closes at it, so it never
 * outlives the session that authenticated it. Every session this package mints has an
 * `exp`; one without is refused, as an expired one is.
 *
 * `sid` is present only on a session minted with one (`completeLogin`'s `keepRefreshToken`);
 * every other session, each one minted before it existed included, reads exactly as before.
 * `issuedAt` is when it was minted. `issuerSid` is the issuer's session it was signed in from, absent when the issuer names none and
 * on a session minted before it was carried; such a session is as valid as any other.
 */
export async function verifySessionEnvelope(
  env: OidcEnv,
  token: string | undefined,
): Promise<{ user: SessionUser; expiresAt: string; issuedAt: string; sid?: string; issuerSid?: string } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, signingKey(env));
    if (!payload.sub || typeof payload.exp !== 'number') return null;
    const sid = nonEmptyString(payload['sid']);
    const { issuedAt, issuerSid } = sessionRefOf(payload);
    return {
      user: userFromClaims(payload),
      expiresAt: new Date(payload.exp * 1000).toISOString(),
      issuedAt,
      ...(sid ? { sid } : {}),
      ...(issuerSid ? { issuerSid } : {}),
    };
  } catch {
    return null;
  }
}

/** What a logout is matched against: whose session it is, from when, and which one at the issuer. */
export interface SessionRef {
  sub: string;
  /** When the session was minted, as ISO 8601, to the second. */
  issuedAt: string;
  issuerSid?: string;
}

function sessionRefOf(payload: { sub?: unknown; iat?: unknown } & Record<string, unknown>): SessionRef {
  const issuerSid = nonEmptyString(payload['isid']);
  return {
    sub: String(payload.sub),
    // Every session is minted with an `iat`; one without is taken as older than any logout.
    issuedAt: new Date((typeof payload.iat === 'number' ? payload.iat : 0) * 1000).toISOString(),
    ...(issuerSid ? { issuerSid } : {}),
  };
}

/**
 * The `SessionRef` a session cookie CLAIMS, read without verifying it: anyone can write one. For
 * asking a store about a session in the same call that fetches the key to verify it with. Use the
 * answer only for a cookie `verifySessionEnvelope` then accepts, and never as who somebody is.
 */
export function peekSessionRef(token: string | undefined): SessionRef | null {
  if (!token) return null;
  try {
    const payload = decodeJwt(token);
    return nonEmptyString(payload.sub) ? sessionRefOf(payload) : null;
  } catch {
    return null;
  }
}

const nonEmptyString = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** Read one cookie value out of a raw `Cookie` header. */
export function readCookie(cookieHeader: string | null | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

/** Convenience: the session behind a request's `Cookie` header (framework-agnostic). */
export function sessionFromHeaders(env: OidcEnv, headers: Headers): Promise<SessionUser | null> {
  return verifySession(env, readCookie(headers.get('cookie'), SESSION_COOKIE));
}

/**
 * Vouch for the session above to a widget embedded from ANOTHER origin —
 * HMAC-SHA-256 over the subject, hex, keyed by a secret that widget's backend also
 * holds. This is the construction Intercom calls `user_hash` and Help Scout calls a
 * Beacon signature, and Substrat's own support desk (ticket0) verifies exactly it.
 *
 * It lives here, beside the thing it vouches FOR, for the reason this whole package
 * exists: the console and the dashboard both embed the desk, so the alternative is
 * the same security-critical MAC written twice, in two workers, with two chances to
 * disagree about encoding. What must never move is which side computes it — the
 * secret stays server-side and the browser only carries the result, which is the
 * entire reason a visitor cannot claim somebody else's identity in devtools.
 *
 * The claim is the subject and nothing else: no expiry, no origin binding. That is
 * the receiving end's model, not a shortcut taken here — a signature is a durable
 * assertion that this deployment believes the bearer is `subject`, so it is minted
 * only for the session's own identity and served `no-store`.
 */
export async function signVisitorIdentity(secret: string, subject: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(subject));
  return Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const cookieOpts = (
  origin: string,
  maxAge: number,
  path = '/',
  sameSite: 'Lax' | 'Strict' = 'Lax',
) => ({
  httpOnly: true,
  secure: origin.startsWith('https:'),
  sameSite,
  path,
  maxAge,
});

export interface MountOptions {
  /** Where to send the browser after a successful login (default '/'). */
  onSuccess?: string;
  /** Where to send after a failed login (default '/?error=auth'). */
  onError?: string;
}

/**
 * A same-origin absolute path, or undefined. Guards the `returnTo` redirect against
 * open-redirect: only a path beginning with a single `/` (no scheme, no `//` network
 * path, no backslash) is allowed — never an absolute URL to another host. ASCII control
 * characters are refused too: the URL parser strips tab and newline before resolving, so
 * `/<TAB>/host` would read as `//host`, and a newline cannot go in a `Location` header.
 */
export function safePath(p: string | null | undefined): string | undefined {
  if (!p || !p.startsWith('/') || p.startsWith('//') || p.includes('\\') || /[\x00-\x1f\x7f]/.test(p)) {
    return undefined;
  }
  return p;
}

/**
 * Mount `/api/auth/login`, `/api/auth/callback`, `/api/auth/logout` on a Hono app.
 * Both platform apps wire the routes identically — cookie flags, redirects and the
 * PKCE round-trip — so the only per-app difference is what happens *after* the
 * session exists (JIT tenant bootstrap vs. staff-roster lookup), which stays in the
 * app. Account switching: `/api/auth/login?prompt=login` forces the IdP to
 * re-authenticate past its SSO cookie; `/api/auth/logout?federated` also ends the
 * IdP session itself.
 */
export function mountOidcRoutes<B extends OidcEnv>(app: Hono<{ Bindings: B }>, opts: MountOptions = {}): void {
  const onSuccess = opts.onSuccess ?? '/';
  const onError = opts.onError ?? '/?error=auth';

  app.get('/api/auth/login', async (c) => {
    const origin = new URL(c.req.url).origin;
    // `screen_hint` and `prompt` are allowlisted (only IdP-recognised values);
    // `login_hint` is passed through — the authorize URL builder encodes it, and the
    // IdP validates it.
    const screen = c.req.query('screen_hint');
    const prompt = c.req.query('prompt');
    const idp = idpOf(c.req.query('idp'));
    // Asked for an issuer this deployment does not have: say so, rather than send the
    // person to the default one and let them think the alternate worked.
    if (!envForIdp(c.env, idp)) {
      console.error('oidc.login.alt_not_configured');
      return c.redirect(onError);
    }
    const { location, flow } = await beginLogin(c.env, origin, {
      returnTo: safePath(c.req.query('returnTo')),
      loginHint: c.req.query('login_hint') || undefined,
      screenHint: screen === 'signup' || screen === 'login' ? screen : undefined,
      prompt: forwardedPrompt(prompt),
      signedOut: getCookie(c, SIGNED_OUT_COOKIE) !== undefined,
      idp,
    });
    setCookie(c, FLOW_COOKIE, flow, cookieOpts(origin, FLOW_MAXAGE));
    return c.redirect(location);
  });

  app.get('/api/auth/callback', async (c) => {
    const origin = new URL(c.req.url).origin;
    const flow = getCookie(c, FLOW_COOKIE);
    deleteCookie(c, FLOW_COOKIE, { path: '/' });
    if (getCookie(c, SIGNED_OUT_COOKIE) !== undefined && !keepsSignedOutMarker(new URL(c.req.url))) {
      deleteCookie(c, SIGNED_OUT_COOKIE, { path: '/' });
    }
    try {
      const { session, returnTo, idToken } = await completeLogin(c.env, origin, new URL(c.req.url), flow);
      setCookie(c, SESSION_COOKIE, session, cookieOpts(origin, SESSION_MAXAGE));
      // Kept for `id_token_hint` at logout — see the logout route. Same lifetime as the
      // session, so the two expire together and a stale hint is never the thing left over.
      //
      // `SameSite=Strict`, unlike the session cookie's `Lax`: a top-level GET navigation
      // IS sent with a Lax cookie, so a hostile page linking to `?federated` would hand
      // the OP a valid hint and get the very confirmation page this feature removes
      // skipped — logout CSRF against the IdP session. Strict withholds the hint from
      // any cross-site navigation, which downgrades that case to the confirmation page
      // and leaves the in-app sign-out (same-site) redirecting straight through. The
      // session cookie stays Lax because the login callback is itself a cross-site
      // navigation back from the issuer and must arrive carrying it.
      setCookie(
        c,
        LOGOUT_HINT_COOKIE,
        idToken,
        cookieOpts(origin, SESSION_MAXAGE, LOGOUT_PATH, 'Strict'),
      );
      return c.redirect(safePath(returnTo) ?? onSuccess);
    } catch (err) {
      // Never swallow silently: a failing login round-trip is undiagnosable in prod
      // otherwise. The reason (token-exchange status, state/nonce mismatch, JWKS
      // verify) goes to Workers Logs; the browser still gets the opaque onError
      // redirect so nothing leaks to the caller.
      console.error('oidc.callback.failed', { reason: err instanceof Error ? err.message : String(err) });
      return c.redirect(onError);
    }
  });

  app.get(LOGOUT_PATH, async (c) => {
    const idTokenHint = getCookie(c, LOGOUT_HINT_COOKIE);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, LOGOUT_HINT_COOKIE, { path: LOGOUT_PATH });
    setCookie(c, SIGNED_OUT_COOKIE, '1', { ...cookieOpts(new URL(c.req.url).origin, SIGNED_OUT_MAXAGE), httpOnly: false });
    // A same-origin `returnTo` lets a "sign out and use another account" flow land
    // back where it started (e.g. an invite link) so the next login is scoped to it.
    const local = safePath(c.req.query('returnTo')) ?? onSuccess;
    // `?federated` also ends the IdP's own SSO session (RP-initiated logout). Opt-in per
    // link: a plain logout stays local (other apps on the shared IdP session keep theirs),
    // and the next sign-in here asks which account either way (`SIGNED_OUT_COOKIE`). Requires the origin to be registered as an
    // allowed logout URL on the IdP client; discovery failure falls back to local.
    if (c.req.query('federated') !== undefined) {
      const origin = new URL(c.req.url).origin;
      const out = await federatedLogout(logoutEnv(c.env, idTokenHint), origin, local, idTokenHint, onSuccess);
      if (out) {
        if (out.returnTo) {
          // Lax, not Strict: it is read on the issuer's cross-site redirect back.
          setCookie(c, LOGOUT_RETURN_COOKIE, out.returnTo, cookieOpts(origin, LOGOUT_RETURN_MAXAGE, LOGGED_OUT_PATH));
        }
        return c.redirect(out.location);
      }
    }
    return c.redirect(local);
  });

  app.get(LOGGED_OUT_PATH, (c) => {
    const back = safePath(getCookie(c, LOGOUT_RETURN_COOKIE)) ?? onSuccess;
    deleteCookie(c, LOGOUT_RETURN_COOKIE, { path: LOGGED_OUT_PATH });
    return c.redirect(back);
  });
}

/**
 * The env a sign-out runs against: the alternate issuer's when the login's ID token
 * names it, else the default. The session records no issuer, but the hint cookie is the
 * ID token that login minted, and its `iss` says which one it came from. It is read
 * unverified, which is safe for this one decision: it can only choose between the two
 * issuers this deployment is configured with, and the issuer it is then sent to verifies
 * it. A missing or unreadable hint means the default, as it always did.
 */
function logoutEnv<B extends OidcEnv>(env: B, idTokenHint: string | undefined): B {
  if (!idTokenHint || !env.OIDC_ALT_ISSUER) return env;
  try {
    // Compared the way discovery compares issuers, so a trailing slash in the configured
    // value still matches the `iss` the issuer's tokens carry.
    if (sameIssuer(decodeJwt(idTokenHint).iss ?? '', env.OIDC_ALT_ISSUER)) return envForIdp(env, 'alt') ?? env;
  } catch {
    // not a JWT: the default issuer's logout, as before
  }
  return env;
}

/**
 * `federatedLogoutUrl` for a caller that has a `returnTo`. The issuer only accepts a
 * `post_logout_redirect_uri` registered on the client, so the default landing path is
 * sent as-is (what is registered today) and any other path goes via `LOGGED_OUT_PATH`,
 * with `returnTo` for the caller to park in `LOGOUT_RETURN_COOKIE`.
 */
export async function federatedLogout(
  env: OidcEnv,
  origin: string,
  local: string,
  idTokenHint?: string,
  defaultPath = '/',
): Promise<{ location: string; returnTo?: string } | null> {
  const viaDefault = local === defaultPath;
  const location = await federatedLogoutUrl(env, origin, viaDefault ? local : LOGGED_OUT_PATH, idTokenHint);
  if (!location) return null;
  return viaDefault ? { location } : { location, returnTo: local };
}

/**
 * Where to send the browser so the ISSUER's own session ends too (OIDC RP-Initiated
 * Logout 1.0) — or `null` when this issuer advertises no such endpoint, or discovery
 * fails. A `null` is not an error the caller has to handle beyond completing the local
 * sign-out it has already done: the person is signed out here either way, and only the
 * issuer's cookie is left standing.
 *
 * ORDER IS THE WHOLE SAFETY PROPERTY. Clear the session cookie FIRST and call this
 * afterwards, never the reverse — an issuer that is down, advertises nothing, or refuses
 * the `post_logout_redirect_uri` must not be able to keep somebody signed in here.
 *
 * `idTokenHint` is the ID token from this login, handed back per §2. Without it the OP
 * cannot tell a real sign-out from a link someone was tricked into following, so it
 * SHOULD (and Better Auth's provider does) interrupt with a "Confirm logout" page — an
 * interstitial in the middle of what the person already asked for. With it the OP
 * verifies the request against the session the hint names and redirects straight
 * through. Absent for a session minted before the caller began keeping it: the
 * confirmation page is then still correct, and the next login puts the hint back.
 *
 * And absent over plaintext. The hint is a signed assertion about who is signed in,
 * travelling in a URL the browser will also put in history and `Referer`; an issuer
 * advertising an `http:` end-session endpoint would have it read off the wire. Loopback
 * is exempt because that is `dev-issuer`, which every demo's local login uses. The
 * redirect itself still happens — it carries no secret — so the person is signed out
 * either way and the OP falls back to asking them to confirm.
 */
export async function federatedLogoutUrl(
  env: OidcEnv,
  origin: string,
  postLogoutPath: string,
  idTokenHint?: string,
): Promise<string | null> {
  try {
    const d = await discover(env.OIDC_ISSUER);
    if (!d.end_session_endpoint) return null;
    const u = new URL(d.end_session_endpoint);
    u.searchParams.set('client_id', env.OIDC_CLIENT_ID);
    u.searchParams.set('post_logout_redirect_uri', `${origin}${postLogoutPath}`);
    if (idTokenHint) {
      if (isAllowedEndpoint(env.OIDC_ISSUER, d.end_session_endpoint)) u.searchParams.set('id_token_hint', idTokenHint);
      else console.warn('oidc.logout.hint_withheld', { reason: 'end_session_endpoint is not https' });
    }
    return u.toString();
  } catch (err) {
    console.error('oidc.logout.discovery_failed', { reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
