import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { DISCOVERY_FAILURE_TTL_MS } from '../src/discovery.js';
import { mountOidcRoutes, LOGOUT_HINT_COOKIE, LOGOUT_RETURN_COOKIE, SESSION_COOKIE, SIGNED_OUT_COOKIE, type OidcEnv } from '../src/index.js';

/**
 * RP-initiated logout, driven through the mounted routes rather than a helper — the
 * question is what the browser is *sent to*, and only the routes decide that.
 *
 * The thing under test is `id_token_hint`. Without it an OP cannot tell a real sign-out
 * from a link someone was tricked into following, so OIDC RP-Initiated Logout §2 says it
 * SHOULD ask the person to confirm, and Better Auth's provider does exactly that: a
 * "Confirm logout" interstitial in the middle of what the person already asked for. The
 * hint is what turns that into a straight redirect, so the cookie carrying it has to
 * survive from the login callback to the logout request — which is the part a helper-level
 * test cannot see.
 */

const APP = 'https://app.test';

let issuers = 0;
let ISSUER: string;
let env: OidcEnv;

let privateKey: CryptoKey;
let jwks: { keys: object[] };
/**
 * What this test's issuer advertises as its `end_session_endpoint` — `null` for an issuer
 * that offers RP-initiated logout at all, and a URL of any scheme for the ones that do.
 */
let endSessionEndpoint: string | null;
/** Whether this test's issuer is reachable at all — its discovery document 503s when not. */
let discoveryDown: boolean;
/** The `prompt_values_supported` this test's issuer lists, or undefined for one that lists none. */
let promptValues: string[] | undefined;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] };
});

beforeEach(() => {
  // Only the clock: the failure window is judged against `Date`.
  vi.useFakeTimers({ toFake: ['Date'] });
  // Per-case issuer: discovery is cached per issuer for the life of the isolate, so a
  // shared one would hand the second case the first case's metadata.
  ISSUER = `https://issuer-logout-${++issuers}.test`;
  env = {
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: 'client-1',
    OIDC_CLIENT_SECRET: 'client-secret-1',
    SESSION_SECRET: 'session-secret-000000000000000000000001',
  };
  endSessionEndpoint = `${ISSUER}/api/auth/oauth2/end-session`;
  discoveryDown = false;
  promptValues = undefined;

  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      if (discoveryDown) return new Response('upstream is down', { status: 503 });
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        ...(endSessionEndpoint ? { end_session_endpoint: endSessionEndpoint } : {}),
        ...(promptValues ? { prompt_values_supported: promptValues } : {}),
      });
    }
    if (url === `${ISSUER}/jwks`) return Response.json(jwks);
    if (url === `${ISSUER}/token`) {
      const nonce = new URLSearchParams(String(init?.body)).get('__nonce');
      const idToken = await new SignJWT({ nonce, sub: 'u-1', email: 'a@example.test', sid: 's-1' })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience(env.OIDC_CLIENT_ID)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({ id_token: idToken, access_token: 'at-1', token_type: 'Bearer' });
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  }) as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function app(): Hono<{ Bindings: OidcEnv }> {
  const a = new Hono<{ Bindings: OidcEnv }>();
  mountOidcRoutes(a);
  return a;
}

/**
 * The `set-cookie` headers, unjoined. `getSetCookie` is the only correct way to read
 * them — `get('set-cookie')` returns one comma-joined string — and it exists in every
 * runtime this package targets; the cast is only because the `@cloudflare/workers-types`
 * `Headers` this project compiles tests against does not declare it yet.
 */
function setCookies(res: Response): string[] {
  return (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
}

/** Every `set-cookie` the response carries, as name → value. */
function cookiesOf(res: Response): Map<string, string> {
  const jar = new Map<string, string>();
  for (const header of setCookies(res)) {
    const pair = header.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return jar;
}

/** The `set-cookie` header for one cookie, whole — attributes included. */
function setCookieFor(res: Response, name: string): string | undefined {
  return setCookies(res).find((h) => h.startsWith(`${name}=`));
}

/**
 * A full login through the mounted routes, returning the cookies the browser now holds.
 * The nonce rides to the stubbed token endpoint through a spare form field so the signed
 * ID token can echo back the one the library itself minted.
 */
async function signIn(a: Hono<{ Bindings: OidcEnv }>, held = ''): Promise<Map<string, string>> {
  const start = await a.request(`${APP}/api/auth/login`, { headers: { cookie: held } }, env);
  const flow = cookiesOf(start).get('sb_oidc_flow')!;
  const authorize = new URL(start.headers.get('location')!);
  const state = authorize.searchParams.get('state')!;
  const nonce = authorize.searchParams.get('nonce')!;

  const original = globalThis.fetch;
  vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== `${ISSUER}/token`) return original(input as RequestInfo, init);
    const body = new URLSearchParams(String(init?.body));
    body.set('__nonce', nonce);
    return original(input as RequestInfo, { ...init, body });
  }) as typeof fetch);

  const back = await a.request(
    `${APP}/api/auth/callback?code=c-1&state=${state}`,
    { headers: { cookie: `sb_oidc_flow=${flow}; ${held}` } },
    env,
  );
  expect(back.status).toBe(302);
  return cookiesOf(back);
}

describe('federated logout', () => {
  it('hands the issuer the ID token from this login, so no confirmation is needed', async () => {
    const a = app();
    const jar = await signIn(a);
    const hint = jar.get(LOGOUT_HINT_COOKIE);
    expect(hint).toBeTruthy();

    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${SESSION_COOKIE}=${jar.get(SESSION_COOKIE)}; ${LOGOUT_HINT_COOKIE}=${hint}` } },
      env,
    );

    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe(`${ISSUER}/api/auth/oauth2/end-session`);
    expect(to.searchParams.get('id_token_hint')).toBe(hint);
    // Still both of the things the OP matches the request against.
    expect(to.searchParams.get('client_id')).toBe('client-1');
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/`);
  });

  it('scopes the hint cookie to the logout path, so it rides one request and not every one', async () => {
    const a = app();
    const start = await a.request(`${APP}/api/auth/login`, {}, env);
    const flow = cookiesOf(start).get('sb_oidc_flow')!;
    const authorize = new URL(start.headers.get('location')!);
    const nonce = authorize.searchParams.get('nonce')!;
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url !== `${ISSUER}/token`) return original(input as RequestInfo, init);
      const body = new URLSearchParams(String(init?.body));
      body.set('__nonce', nonce);
      return original(input as RequestInfo, { ...init, body });
    }) as typeof fetch);
    const back = await a.request(
      `${APP}/api/auth/callback?code=c-1&state=${authorize.searchParams.get('state')}`,
      { headers: { cookie: `sb_oidc_flow=${flow}` } },
      env,
    );

    const header = setCookieFor(back, LOGOUT_HINT_COOKIE)!;
    expect(header).toContain('Path=/api/auth/logout');
    expect(header).toContain('HttpOnly');
    // Strict, not Lax: a Lax cookie IS sent on a top-level cross-site GET, which is
    // exactly the navigation a hostile page would use to skip the OP's confirmation.
    // Enforcement is the browser's; the attribute is what this can assert.
    expect(header).toContain('SameSite=Strict');
    // The session cookie is the one that must reach every route, and it stays Lax —
    // the login callback is a cross-site navigation back from the issuer.
    const session = setCookieFor(back, SESSION_COOKIE)!;
    expect(session).toContain('Path=/');
    expect(session).toContain('SameSite=Lax');
  });

  it('clears the hint on the way out, on the path it was set with', async () => {
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    // A Max-Age=0 whose path does not match the original deletes nothing, so the path is
    // the assertion — not merely that something was cleared.
    const cleared = setCookieFor(res, LOGOUT_HINT_COOKIE)!;
    expect(cleared).toContain('Path=/api/auth/logout');
    expect(cleared).toMatch(/Max-Age=0/);
  });

  it('still logs out when there is no hint — a session minted before this version', async () => {
    const a = app();
    const jar = await signIn(a);

    // The browser holds the session but not the hint: the OP will show its confirmation
    // page, which is correct, and the next login puts the hint back.
    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${SESSION_COOKIE}=${jar.get(SESSION_COOKIE)}` } },
      env,
    );

    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe(`${ISSUER}/api/auth/oauth2/end-session`);
    expect(to.searchParams.has('id_token_hint')).toBe(false);
  });

  it('gives the issuer one fixed URL for a per-request returnTo, and resumes there after', async () => {
    // The issuer matches post_logout_redirect_uri EXACTLY against the client's allowed
    // logout URLs, so `/invite/<token>` can never be one of them.
    const a = app();
    const jar = await signIn(a);
    const path = '/invite/abc.def';

    const res = await a.request(
      `${APP}/api/auth/logout?federated&returnTo=${encodeURIComponent(path)}`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );
    const to = new URL(res.headers.get('location')!);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/api/auth/logged-out`);
    expect(decodeURIComponent(cookiesOf(res).get(LOGOUT_RETURN_COOKIE)!)).toBe(path);
    // Scoped to the one route that reads it, not sent with every request.
    const parked = setCookieFor(res, LOGOUT_RETURN_COOKIE)!;
    expect(parked).toContain('Path=/api/auth/logged-out');
    expect(parked).toContain('HttpOnly');
    expect(parked).toContain('SameSite=Lax');

    const back = await a.request(
      `${APP}/api/auth/logged-out`,
      { headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent(path)}` } },
      env,
    );
    expect(back.headers.get('location')).toBe(path);
    expect(setCookieFor(back, LOGOUT_RETURN_COOKIE)).toContain('Max-Age=0');
  });

  it('keeps a query string on the way back, which is how a page learns it was a switch of account', async () => {
    // The dashboard's "Use another account" returns to `<path>?switch-account=1`, and the sign-in
    // it then starts asks for the account chooser; the marker has to arrive whole.
    const a = app();
    const jar = await signIn(a);
    const path = '/acme/apps?view=logs&switch-account=1#x';
    const res = await a.request(
      `${APP}/api/auth/logout?federated&returnTo=${encodeURIComponent(path)}`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );
    const back = await a.request(
      `${APP}/api/auth/logged-out`,
      { headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${cookiesOf(res).get(LOGOUT_RETURN_COOKIE)}` } },
      env,
    );
    expect(back.headers.get('location')).toBe(path);
  });

  it('never resumes at another origin from the return cookie', async () => {
    const a = app();
    const back = await a.request(
      `${APP}/api/auth/logged-out`,
      { headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent('//evil.test/x')}` } },
      env,
    );
    expect(back.headers.get('location')).toBe('/');
  });

  // The URL parser strips tab and newline before resolving, so `/<TAB>/evil.test` reads as
  // `//evil.test`; a newline in a Location header throws. None may survive either side.
  const CONTROL = ['/\t/evil.test', '/\n/evil.test', '/\r/evil.test', '/\x7f/evil.test', '/ok\nx', '/ok\tx'];

  it.each(CONTROL)('falls back to / for a control character in the return cookie: %j', async (value) => {
    const a = app();
    const back = await a.request(
      `${APP}/api/auth/logged-out`,
      { headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent(value)}` } },
      env,
    );
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/');
  });

  it.each(CONTROL)('parks no cookie for a control character in returnTo: %j', async (value) => {
    const a = app();
    const jar = await signIn(a);
    const res = await a.request(
      `${APP}/api/auth/logout?federated&returnTo=${encodeURIComponent(value)}`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );
    const to = new URL(res.headers.get('location')!);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/`);
    expect(setCookieFor(res, LOGOUT_RETURN_COOKIE)).toBeUndefined();
  });

  it.each(CONTROL)('falls back on the plain logout and login sinks too: %j', async (value) => {
    const a = app();
    const out = await a.request(`${APP}/api/auth/logout?returnTo=${encodeURIComponent(value)}`, {}, env);
    expect(out.headers.get('location')).toBe('/');
  });

  it('stays local when the issuer advertises no end-session endpoint', async () => {
    endSessionEndpoint = null;
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout?federated&returnTo=/bye`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    expect(res.headers.get('location')).toBe('/bye');
  });

  it('withholds the hint from a plaintext end-session endpoint, but still signs out', async () => {
    endSessionEndpoint = 'http://logout.test/end-session';
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    // The redirect still happens — it carries no secret, and the person is signed out
    // either way. What must not travel over plaintext is the signed assertion about who
    // they are, in a URL that also lands in history and `Referer`.
    const to = new URL(res.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('http://logout.test/end-session');
    expect(to.searchParams.has('id_token_hint')).toBe(false);
    expect(to.searchParams.get('client_id')).toBe('client-1');
  });

  it('withholds the hint from a plaintext loopback endpoint an https issuer names', async () => {
    endSessionEndpoint = 'http://localhost:8879/logout';
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    expect(new URL(res.headers.get('location')!).searchParams.has('id_token_hint')).toBe(false);
  });

  it('still sends the hint to a loopback endpoint — the dev issuer', async () => {
    // Plaintext loopback is for a loopback issuer only: the issuer here is the dev one.
    ISSUER = `http://localhost:${8800 + issuers}`;
    env = { ...env, OIDC_ISSUER: ISSUER };
    endSessionEndpoint = `${ISSUER}/logout`;
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout?federated`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    const to = new URL(res.headers.get('location')!);
    expect(to.searchParams.get('id_token_hint')).toBe(jar.get(LOGOUT_HINT_COOKIE));
  });

  it('does not poison later logins when discovery fails during the logout', async () => {
    // Discovery is cached per issuer for the life of the isolate, and a federated logout
    // is the one lookup that fails QUIETLY — it degrades to a local sign-out. If the
    // rejection stayed in the cache, this one request would take every later login in
    // the isolate down with it, long after the issuer came back.
    discoveryDown = true;
    const a = app();

    const out = await a.request(`${APP}/api/auth/logout?federated&returnTo=/bye`, {}, env);
    expect(out.headers.get('location')).toBe('/bye');

    // Remembered for the failure window only, so the issuer's recovery is seen after it.
    discoveryDown = false;
    vi.setSystemTime(Date.now() + DISCOVERY_FAILURE_TTL_MS + 1);
    const jar = await signIn(a);
    expect(jar.get(SESSION_COOKIE)).toBeTruthy();
  });

  it('does not reach the issuer without ?federated', async () => {
    const a = app();
    const jar = await signIn(a);

    const res = await a.request(
      `${APP}/api/auth/logout`,
      { headers: { cookie: `${LOGOUT_HINT_COOKIE}=${jar.get(LOGOUT_HINT_COOKIE)}` } },
      env,
    );

    expect(res.headers.get('location')).toBe('/');
  });
});

describe('the sign-in after a sign-out', () => {
  const MARKED = `${SIGNED_OUT_COOKIE}=1`;
  /** The `prompt` a visit to the login route sends the issuer, or null. */
  const promptOf = async (cookie: string, query = ''): Promise<string | null> => {
    const res = await app().request(`${APP}/api/auth/login${query}`, { headers: { cookie } }, env);
    return new URL(res.headers.get('location')!).searchParams.get('prompt');
  };

  it.each(['', '?federated'])('marks a logout%s with a cookie the page can read, for ten minutes', async (query) => {
    const res = await app().request(`${APP}/api/auth/logout${query}`, {}, env);
    const header = setCookieFor(res, SIGNED_OUT_COOKIE)!;
    expect(header).toBe(`${SIGNED_OUT_COOKIE}=1; Max-Age=600; Path=/; Secure; SameSite=Lax`);
  });

  it.each<[string, string[] | undefined, string | null]>([
    ['lists nothing', undefined, 'select_account'],
    ['lists the chooser', ['login', 'select_account'], 'select_account'],
    ['lists only login', ['none', 'login', 'consent'], 'login'],
    ['lists neither', ['none'], null],
  ])('asks which account, the way an issuer that %s understands', async (_, values, sent) => {
    promptValues = values;
    expect(await promptOf(MARKED)).toBe(sent);
  });

  it('asks nothing of a first sign-in, and leaves a prompt the link names alone', async () => {
    expect(await promptOf('')).toBeNull();
    expect(await promptOf(MARKED, '?prompt=login')).toBe('login');
  });

  it('is over once somebody has signed in', async () => {
    const a = app();
    // A value of '' is the clear; a sign-in that followed no sign-out writes nothing.
    expect((await signIn(a, MARKED)).get(SIGNED_OUT_COOKIE)).toBe('');
    expect((await signIn(a)).has(SIGNED_OUT_COOKIE)).toBe(false);
  });

  it.each([
    ['survives the person backing out, so the next try asks again', 'access_denied', false],
    ['does not survive an issuer refusing the request, so a retry is not refused the same way', 'account_selection_required', true],
  ])('%s', async (_, error, cleared) => {
    const back = await app().request(`${APP}/api/auth/callback?error=${error}`, { headers: { cookie: MARKED } }, env);
    expect(back.headers.get('location')).toBe('/?error=auth');
    expect(setCookieFor(back, SIGNED_OUT_COOKIE) !== undefined).toBe(cleared);
  });
});
