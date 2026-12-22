import { recordAuthCheck } from '@substrat-run/contracts/auth-diagnostics';
import {
  identifyEmail,
  beginLogin,
  forwardedPrompt,
  completeLogin,
  federatedLogout,
  verifySessionEnvelope,
  verifyLogoutToken,
  LogoutTokenRefused,
  readCookie,
  safePath,
  keepsSignedOutMarker,
  SESSION_COOKIE,
  FLOW_COOKIE,
  LOGOUT_HINT_COOKIE,
  LOGOUT_PATH,
  LOGGED_OUT_PATH,
  LOGOUT_RETURN_COOKIE,
  LOGOUT_RETURN_MAXAGE,
  SIGNED_OUT_COOKIE,
  SIGNED_OUT_MAXAGE,
  SESSION_MAXAGE,
  FLOW_MAXAGE,
  type OidcEnv,
} from '@substrat-run/oidc-rp';
import { sameIssuer } from '@substrat-run/oidc-rp/discovery';
import { isPersonaIssuer, mcpResourceOf, PROBLEM_CONTENT_TYPE, problemForStatus } from '@substrat-run/contracts';
import type { AuthProvider, AuthSubject, ResolveOptions } from './provider.js';
import { oidcAuthProvider, type DelegationOption } from './oidc.js';
import { cookieDomainDecision } from './cookie-domain.js';
import { mcpDiscovery } from './mcp-discovery.js';
import type { RefreshStore } from './session-refresh.js';
import type { EndedSessions } from './ended-sessions.js';

/** Where the issuer posts a logout token (OIDC Back-Channel Logout 1.0): this path on any of the app's hostnames. */
export const BACKCHANNEL_LOGOUT_PATH = '/api/auth/backchannel-logout';

/**
 * Standard OIDC as a full RELYING PARTY `AuthProvider` — the browser-login counterpart
 * of `oidcAuthProvider` (which only verifies presented bearer tokens). `handle` owns the
 * server-side Authorization-Code + PKCE round-trip on the same paths every provider uses
 * (`/api/auth/login` → issuer → `/api/auth/callback` → session cookie → `/api/auth/logout`),
 * and `resolve` verifies the session cookie — falling back to bearer verification so API
 * clients keep working against the same instance.
 *
 * Config is a PLAIN OBJECT, not worker env: a hosted vertical builds it per request from
 * the scope's delivered `substrat:auth` (vertical-auth-detach.md §2.2-§2.3) plus the
 * tenant's DO-minted session secret — one script, many issuers. The `oidc-rp` internals
 * already take their env as a parameter everywhere, so this is the same battle-tested
 * flow the dashboard and console run, pointed at per-instance config.
 */
export interface OidcRpConfig {
  /** The issuer origin — a team's Auth Server app, Supabase, Auth0, Keycloak, … */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Signs the flow + session cookies. Per-instance (DO-minted), never a worker binding. */
  sessionSecret: string;
  /** Expected `aud` for PRESENTED bearer tokens (the API-client path), if the issuer sets one. */
  audience?: string;
  /**
   * The issuer is shared with other clients: a team auth-server, which the dashboard marks
   * by delivering `SHARED_ISSUER_CONFIG_KEY` (#1683). With no `audience`, a presented bearer
   * must then be THIS app's own token — its own `id_token`, a token issued to its client,
   * or an access token for its own MCP resource — never another client's that the same
   * issuer happened to sign. Unset, the bearer path is exactly what it was.
   */
  sharedIssuer?: boolean;
  /**
   * Accept delegated tokens from these actors (#1824, #3161) — at this app's MCP endpoint on the
   * `mcp` channel, through `resolveOnBehalf` on the `peer` channel — see `OidcConfig.delegation`.
   * Takes effect only with `sharedIssuer`: a team auth server is the issuer that mints them.
   * Absent, a bearer carrying `act` is refused, and `resolveOnBehalf` admits nothing.
   */
  delegation?: DelegationOption;
  /**
   * Keep each session's refresh token server-side, so this app can later act for the person at
   * another app (`delegatedToken`, #3161). Set, login also asks for `offline_access`; the
   * callback stores the token under a random `sid` the session cookie carries, logout deletes
   * it, and a resolved session exposes `AuthSubject.sid`. The token never goes into a cookie.
   * Absent, nothing is asked for or kept, exactly as before.
   */
  refreshStore?: RefreshStore;
  /**
   * `false`, with `refreshStore`: ask for and keep nothing new, exactly as with no store, while logout
   * still deletes the row a session kept earlier (K-67: a switch that stops keeping tokens leaves
   * none behind a sign-out). Absent: the store keeps, as above.
   */
  keepRefreshTokens?: false;
  /**
   * Where the sessions the issuer ended are recorded. Set, `BACKCHANNEL_LOGOUT_PATH` takes the
   * issuer's logout tokens and `resolve` refuses a session one of them ended. Absent, a session
   * lasts until it expires or its browser signs out, and that path is a 404.
   */
  endedSessions?: EndedSessions;
  /**
   * Share the login across every surface under this parent domain (`acme.se` covers
   * `crm.` and `eka.` alike) — the session cookie is set with `Domain=…` instead of
   * host-only. Delivered per scope (`substrat:auth`), validated against the request host
   * where the cookie is set (cookie-domain.ts); invalid ⇒ host-only, never broken sign-in.
   */
  cookieDomain?: string;
  /** Trusted platform zones from PLATFORM_BASE_DOMAINS on the serving worker. */
  platformBaseDomains?: readonly string[];
}

const envOf = (cfg: OidcRpConfig): OidcEnv => ({
  OIDC_ISSUER: cfg.issuer,
  OIDC_CLIENT_ID: cfg.clientId,
  OIDC_CLIENT_SECRET: cfg.clientSecret,
  // A previously issued platform-domain cookie can reach another tenant before this
  // browser returns for cleanup. Rotate the signing key for that configuration so the
  // old credential is refused immediately; new host-only sessions use the new key.
  SESSION_SECRET: cookieDomainDecision(
    cfg.cookieDomain,
    cfg.cookieDomain?.trim().replace(/^\./, '') ?? '',
    cfg.platformBaseDomains,
  ).cleanupDomain ? `${cfg.sessionSecret}\u0000platform-domain-v2` : cfg.sessionSecret,
});

/**
 * Serialize one Set-Cookie value — HttpOnly, and by default Lax on path=/ (the oidc-rp mount's flags).
 *
 * `framed` is a seeded preview's deployment (#3145): the studio shows it in a cross-site frame,
 * where no Lax or Strict cookie is ever sent, so its login would complete and land signed out.
 * There every cookie is `SameSite=None; Secure; Partitioned` (CHIPS): stored apart for each
 * top-level site, so a cookie set inside the studio is never sent anywhere else. A production
 * install is never framed, and keeps its flags.
 */
function cookie(
  name: string,
  value: string,
  origin: string,
  maxAge: number,
  domain?: string | null,
  path = '/',
  sameSite: 'Lax' | 'Strict' = 'Lax',
  framed = false,
  httpOnly = true,
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`,
    ...(httpOnly ? ['HttpOnly'] : []),
    `SameSite=${framed ? 'None' : sameSite}`,
  ];
  if (domain) parts.push(`Domain=${domain}`);
  if (framed) parts.push('Secure', 'Partitioned');
  else if (origin.startsWith('https:')) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Set the session cookie, host-only or domain-wide. A domain cookie and a host-only
 * cookie with the same name are DISTINCT cookies to the browser, and a stale host-only
 * one (from before `cookieDomain` was configured) would shadow the shared session on
 * this hostname — so setting the domain variant also clears the host-only one, and
 * clearing (logout) always clears both.
 */
function sessionCookies(value: string, origin: string, maxAge: number, domain: string | null, framed: boolean): string[] {
  if (!domain) return [cookie(SESSION_COOKIE, value, origin, maxAge, null, '/', 'Lax', framed)];
  return [cookie(SESSION_COOKIE, value, origin, maxAge, domain, '/', 'Lax', framed), cookie(SESSION_COOKIE, '', origin, 0, null, '/', 'Lax', framed)];
}

/**
 * The login's ID token, kept ONLY to be handed back to the issuer as `id_token_hint`
 * when this session is signed out federated — see `federatedLogout`, and the same
 * cookie `mountOidcRoutes` sets.
 *
 * Two attributes differ from the session cookie, both deliberately:
 *
 *  - **`Path=/api/auth/logout`**, so the hint rides exactly one request in the session's
 *    life instead of every one. It is not a credential this app ever reads.
 *  - **`SameSite=Strict`**, where the session is Lax. A Lax cookie IS sent on a
 *    top-level cross-site GET, so a hostile page linking to `?federated` would hand the
 *    OP a valid hint and get the very confirmation page this removes skipped — logout
 *    CSRF against the issuer session. Strict withholds the hint from any cross-site
 *    navigation, which downgrades that case to the confirmation page and leaves the
 *    in-app sign-out (same-site) redirecting straight through. The session cookie stays
 *    Lax because the login callback is itself a cross-site navigation back from the
 *    issuer and must arrive carrying it.
 *
 * The `cookieDomain` treatment follows the session's, for the same reason: on a
 * multi-surface install (K-26) the sign-in is shared, so the sign-out has to work from
 * whichever surface the person is on rather than only the one they logged in through.
 */
function hintCookies(value: string, origin: string, maxAge: number, domain: string | null, framed: boolean): string[] {
  if (!domain) return [cookie(LOGOUT_HINT_COOKIE, value, origin, maxAge, null, LOGOUT_PATH, 'Strict', framed)];
  return [
    cookie(LOGOUT_HINT_COOKIE, value, origin, maxAge, domain, LOGOUT_PATH, 'Strict', framed),
    cookie(LOGOUT_HINT_COOKIE, '', origin, 0, null, LOGOUT_PATH, 'Strict', framed),
  ];
}

/**
 * "Somebody signed out here a moment ago" (`SIGNED_OUT_COOKIE`), readable by the page. It follows
 * the session's `cookieDomain`: a sign-out on one surface is one on all of them, so the next
 * sign-in asks whichever surface it starts from.
 */
function signedOutCookie(value: string, origin: string, maxAge: number, domain: string | null, framed: boolean): string {
  return cookie(SIGNED_OUT_COOKIE, value, origin, maxAge, domain, '/', 'Lax', framed, false);
}

function redirectWith(location: string, cookies: string[]): Response {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status: 302, headers });
}

// Bearer verifiers cached per issuer+audience(+own client, on a shared issuer)(+delegation)
// so the JWKS fetch survives across requests in an isolate even though the provider object
// itself is per-request. The client is part of the key because two apps on one team
// auth-server share an issuer and must never share a verifier that admits the other's
// tokens; the delegation is, because a verifier built with it admits tokens one built
// without it refuses (#1824).
type BearerVerifier = ReturnType<typeof oidcAuthProvider>;
const bearerCache = new Map<string, BearerVerifier>();
function bearerVerifier(cfg: OidcRpConfig): BearerVerifier {
  // A delivered `audience` still wins over it; `oidcAuthProvider` is where that is decided.
  const own = cfg.sharedIssuer ? cfg.clientId : undefined;
  const delegation: DelegationOption | undefined = cfg.delegation
    ? {
        actors: [...cfg.delegation.actors],
        ...(cfg.delegation.maxLifetimeSeconds === undefined ? {} : { maxLifetimeSeconds: cfg.delegation.maxLifetimeSeconds }),
        ...(cfg.delegation.channels === undefined ? {} : { channels: [...cfg.delegation.channels] }),
      }
    : undefined;
  const key = JSON.stringify([
    cfg.issuer,
    cfg.audience ?? '',
    own ?? '',
    // NaN would stringify as null and collide with "no bound", so the bound is keyed as text.
    // Absent channels and `['mcp']` admit the same, but are keyed apart rather than relied on.
    delegation
      ? [[...delegation.actors].sort(), String(delegation.maxLifetimeSeconds), delegation.channels ? [...delegation.channels].sort() : null]
      : null,
  ]);
  let p = bearerCache.get(key);
  if (!p) {
    p = oidcAuthProvider({
      issuer: cfg.issuer,
      ...(cfg.audience ? { audience: cfg.audience } : {}),
      ...(own ? { clientId: own, resourceOf: (origin: string) => mcpResourceOf(origin) } : {}),
      ...(delegation ? { delegation } : {}),
    });
    bearerCache.set(key, p);
  }
  return p;
}

/**
 * The address a door hands `getScope` as `verifiedEmail` (K-61): the one `identifyEmail` admits,
 * or null. The break-glass is deliberately not read: it keeps a person signed in, and an address
 * nobody verified must not claim anything. A delegated token is another app acting for the
 * person, so it proves nothing about the address either.
 */
export function verifiedEmailOf(subject: AuthSubject | null): string | null {
  if (subject === null || subject.delegation !== undefined) return null;
  return identifyEmail({}, { id: subject.sub, email: subject.email ?? undefined, emailVerified: subject.emailVerified }).email;
}

export function oidcRpAuthProvider(cfg: OidcRpConfig): AuthProvider & Required<Pick<AuthProvider, 'resolveOnBehalf'>> {
  const env = envOf(cfg);
  const framed = isPersonaIssuer(cfg.issuer);
  const store = cfg.refreshStore;
  /** Whether sign-in asks for and keeps a refresh token now; logout deletes one whenever a store is wired. */
  const keeps = store !== undefined && cfg.keepRefreshTokens !== false;

  /**
   * Forget the refresh token a session cookie names, if it names one. Never throws: the cookies
   * are cleared on the response whatever happens here, and a row left behind is unreachable
   * without the cookie that held its `sid`.
   */
  async function forgetRefresh(cookieHeader: string | null): Promise<void> {
    if (!store) return;
    await forgetRefreshOf((await verifySessionEnvelope(env, readCookie(cookieHeader, SESSION_COOKIE)))?.sid);
  }
  async function forgetRefreshOf(sid: string | undefined): Promise<void> {
    if (!store || !sid) return;
    try {
      await store.delete(sid);
    } catch (err) {
      console.error('oidc.logout.refresh_delete_failed', { error: err instanceof Error ? err.name : typeof err });
    }
  }

  /**
   * The issuer says a session ended there. 200 once it is recorded; 400 for a token that must not
   * be acted on; 503 when the issuer's keys could not be read, so it was never judged and may be
   * sent again. The body is a problem document carrying the `error` member §2.8 asks for.
   */
  async function backchannelLogout(request: Request, ended: EndedSessions): Promise<Response> {
    const answer = (status: number, error?: string, detail = ''): Response =>
      new Response(error ? JSON.stringify({ ...problemForStatus(status, detail, BACKCHANNEL_LOGOUT_PATH), error, error_description: detail }) : null, {
        status,
        headers: { 'cache-control': 'no-store', ...(error ? { 'content-type': PROBLEM_CONTENT_TYPE } : {}) },
      });
    const [token, ...more] = new URLSearchParams(await request.text()).getAll('logout_token');
    if (!token || more.length > 0) return answer(400, 'invalid_request', 'the body must carry one logout_token');
    let logout;
    try {
      logout = await verifyLogoutToken(env, token);
    } catch (err) {
      if (err instanceof LogoutTokenRefused) {
        console.warn('oidc.backchannel_logout.refused', { reason: err.message });
        return answer(400, 'invalid_request', err.message);
      }
      console.error('oidc.backchannel_logout.unjudged', { reason: err instanceof Error ? err.message : String(err) });
      return answer(503, 'temporarily_unavailable', "the issuer's keys could not be read");
    }
    await ended.record(logout);
    return answer(200);
  }

  async function handle(request: Request): Promise<Response> {
    const discovery = mcpDiscovery(request, cfg.issuer);
    if (discovery) return discovery;
    const url = new URL(request.url);
    const origin = url.origin;
    // The flow cookie stays HOST-ONLY even with a cookieDomain: the code flow begins and
    // completes on one hostname (redirect_uri is this origin's callback), and a domain-wide
    // flow cookie would only let two surfaces' concurrent logins clobber each other.
    const { domain, cleanupDomain } = cookieDomainDecision(cfg.cookieDomain, url.hostname, cfg.platformBaseDomains);
    const cleanup = cleanupDomain ? [
      cookie(SESSION_COOKIE, '', origin, 0, cleanupDomain),
      cookie(LOGOUT_HINT_COOKIE, '', origin, 0, cleanupDomain, LOGOUT_PATH, 'Strict'),
    ] : [];

    if (url.pathname === '/api/auth/login') {
      const screen = url.searchParams.get('screen_hint');
      // `prompt=create` is forwarded too, for an invite link (#3345); `beginLogin` sends it only
      // to an issuer that advertises it.
      // `prompt` is forwarded (allowlisted to the IdP-recognised values) for the same
      // reason `mountOidcRoutes` forwards it: without it, "sign in as someone else" cannot
      // work against an issuer holding a live SSO session — it silently re-authenticates
      // the user already signed in, and no amount of clicking changes who you are.
      const prompt = url.searchParams.get('prompt');
      const { location, flow } = await beginLogin(env, origin, {
        returnTo: safePath(url.searchParams.get('returnTo')),
        loginHint: url.searchParams.get('login_hint') || undefined,
        screenHint: screen === 'signup' || screen === 'login' ? screen : undefined,
        prompt: forwardedPrompt(prompt),
        signedOut: readCookie(request.headers.get('cookie'), SIGNED_OUT_COOKIE) !== undefined,
        ...(keeps ? { offlineAccess: true } : {}),
      });
      return redirectWith(location, [cookie(FLOW_COOKIE, flow, origin, FLOW_MAXAGE, null, '/', 'Lax', framed), ...cleanup]);
    }

    if (url.pathname === '/api/auth/callback') {
      const flow = readCookie(request.headers.get('cookie'), FLOW_COOKIE);
      const clearFlow = cookie(FLOW_COOKIE, '', origin, 0, null, '/', 'Lax', framed);
      const marked = readCookie(request.headers.get('cookie'), SIGNED_OUT_COOKIE) !== undefined;
      const clearMarker = marked && !keepsSignedOutMarker(url) ? [signedOutCookie('', origin, 0, domain, framed)] : [];
      try {
        const { session, returnTo, idToken, user, refreshToken, sid } = await completeLogin(
          env,
          origin,
          url,
          flow,
          keeps ? { keepRefreshToken: true } : {},
        );
        if (keeps && store && sid && refreshToken) {
          // A store that fails costs this person delegated calls (the `sid` names no row, so
          // `delegatedToken` asks them to sign in again), never the sign-in itself.
          try {
            await store.put(sid, { sub: user.id, refreshToken });
          } catch (err) {
            console.error('oidc.callback.refresh_store_failed', { error: err instanceof Error ? err.name : typeof err });
          }
        }
        return redirectWith(safePath(returnTo) ?? '/', [
          clearFlow,
          ...clearMarker,
          ...sessionCookies(session, origin, SESSION_MAXAGE, domain, framed),
          // Same lifetime as the session, so the two expire together and a stale hint is
          // never the thing left over.
          ...hintCookies(idToken, origin, SESSION_MAXAGE, domain, framed),
          ...cleanup,
        ]);
      } catch (err) {
        // Loud in the logs, opaque to the browser — same stance as the oidc-rp mount.
        console.error('oidc.callback.failed', { reason: err instanceof Error ? err.message : String(err) });
        return redirectWith('/?error=auth', [clearFlow, ...clearMarker, ...cleanup]);
      }
    }

    if (url.pathname === LOGOUT_PATH) {
      await forgetRefresh(request.headers.get('cookie'));
      const local = safePath(url.searchParams.get('returnTo')) ?? '/';
      const cleared = [
        ...sessionCookies('', origin, 0, domain, framed),
        ...hintCookies('', origin, 0, domain, framed),
        ...cleanup,
        signedOutCookie('1', origin, SIGNED_OUT_MAXAGE, domain, framed),
      ];
      /**
       * `?federated` ALSO ends the issuer's own session (OIDC RP-Initiated Logout 1.0).
       * Opt-in per link, as in `mountOidcRoutes`: a plain logout stays local, which is what
       * a surface sharing an issuer session with others wants. The next sign-in here asks
       * which account either way (`SIGNED_OUT_COOKIE`).
       *
       * The cookies above are on THIS response, whatever happens next: an issuer that is
       * down, advertises no end-session endpoint, or refuses our
       * `post_logout_redirect_uri` can only leave its own session standing — never keep
       * somebody signed in here.
       */
      if (url.searchParams.has('federated')) {
        const hint = readCookie(request.headers.get('cookie'), LOGOUT_HINT_COOKIE);
        const out = await federatedLogout(env, origin, local, hint);
        if (out) {
          // The issuer matches the redirect URI exactly, so a per-request `returnTo` waits
          // in a cookie while the issuer is given the fixed `LOGGED_OUT_PATH`. Lax: it is
          // read on the issuer's cross-site redirect back.
          const park = out.returnTo
            ? [cookie(LOGOUT_RETURN_COOKIE, out.returnTo, origin, LOGOUT_RETURN_MAXAGE, null, LOGGED_OUT_PATH)]
            : [];
          return redirectWith(out.location, [...cleared, ...park]);
        }
      }
      return redirectWith(local, cleared);
    }

    if (url.pathname === LOGGED_OUT_PATH) {
      const back = safePath(readCookie(request.headers.get('cookie'), LOGOUT_RETURN_COOKIE)) ?? '/';
      return redirectWith(back, [cookie(LOGOUT_RETURN_COOKIE, '', origin, 0, null, LOGGED_OUT_PATH)]);
    }

    if (url.pathname === BACKCHANNEL_LOGOUT_PATH && request.method === 'POST' && cfg.endedSessions) {
      return backchannelLogout(request, cfg.endedSessions);
    }

    // Anything else under /api/auth/* (sign-up, password endpoints, …) has no server
    // here — accounts live at the issuer. A problem document, never a fall-through to the SPA;
    // `issuer` rides beside it as an extension member (RFC 9457 §3.2), so a caller can follow it.
    return new Response(
      JSON.stringify({
        ...problemForStatus(404, 'this instance authenticates at its OIDC issuer', url.pathname),
        issuer: cfg.issuer,
      }),
      { status: 404, headers: { 'content-type': PROBLEM_CONTENT_TYPE } },
    );
  }

  async function resolve(headers: Headers, url?: string, options?: ResolveOptions): Promise<AuthSubject | null> {
    const cookie = readCookie(headers.get('cookie'), SESSION_COOKIE);
    const envelope = await verifySessionEnvelope(env, cookie);
    const ended = envelope !== null && (await endedHere(envelope));
    // Its refresh token has no other use: nothing can present the session it belongs to.
    if (ended) await forgetRefreshOf(envelope.sid);
    if (envelope && !ended) {
      recordAuthCheck({ stage: 'session', outcome: 'accepted', reason: 'verified' });
      const session = envelope.user;
      return {
        sub: session.id,
        email: session.email ?? null,
        name: session.name ?? null,
        // Passed through as-is, `undefined` included: the session says what the issuer
        // said, and an absent claim is a fact about the issuer, not a missing value.
        emailVerified: session.emailVerified,
        expiresAt: envelope.expiresAt,
        // Only while this app keeps refresh tokens: a `sid` minted under a store that has since
        // been taken away names a row nothing will read.
        ...(store && envelope.sid ? { sid: envelope.sid } : {}),
      };
    }
    if (cookie) recordAuthCheck({ stage: 'session', outcome: 'refused', reason: 'session-invalid' });
    // No cookie session — an API client presenting the issuer's own token directly. On a
    // shared issuer it must be one minted for THIS app (#1683); `url` names our resource.
    // `options` carries the MCP endpoint's channel, which only a bearer can use (#1824).
    return bearerVerifier(cfg).resolve(headers, url, options);
  }

  /** Has THIS app's issuer ended the session? Another issuer configured in the tenant has no say over it. */
  async function endedHere(envelope: NonNullable<Awaited<ReturnType<typeof verifySessionEnvelope>>>): Promise<boolean> {
    if (!cfg.endedSessions) return false;
    const { issuedAt, issuerSid } = envelope;
    const by = await cfg.endedSessions.endedBy({ sub: envelope.user.id, issuedAt, ...(issuerSid ? { issuerSid } : {}) });
    return by.some((issuer) => sameIssuer(issuer, cfg.issuer));
  }

  /** The peer door (#3161): the bearer verifier's, which holds the delegation option. */
  function resolveOnBehalf(token: string): Promise<AuthSubject | null> {
    return bearerVerifier(cfg).resolveOnBehalf(token);
  }

  return { handle, resolve, resolveOnBehalf };
}
