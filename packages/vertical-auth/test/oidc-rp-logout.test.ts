import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { LOGOUT_HINT_COOKIE, LOGOUT_RETURN_COOKIE, SESSION_COOKIE, FLOW_COOKIE, SIGNED_OUT_COOKIE, mintSession } from '@substrat-run/oidc-rp';
import { oidcRpAuthProvider, type OidcRpConfig } from '../src/oidc-rp-provider.js';
import type { RefreshEntry, RefreshStore } from '../src/session-refresh.js';
import type { EndedSessions } from '../src/ended-sessions.js';

/**
 * RP-initiated logout through the hosted-vertical provider — the same question
 * `packages/oidc-rp`'s own logout suite asks of the mounted routes, asked here because a
 * vertical never mounts those: it composes THIS provider, and until now that half kept no
 * ID token and could therefore only ever ask the issuer to log someone out anonymously.
 *
 * What that costs is a screen. Without `id_token_hint` an OP cannot tell a real sign-out
 * from a link someone was tricked into following, so OIDC RP-Initiated Logout §2 says it
 * SHOULD ask the person to confirm — and Better Auth's provider does exactly that, with a
 * "Confirm logout" page in the middle of what the person already asked for. The hint is
 * what turns that into a straight redirect, so the cookie carrying it has to survive from
 * the login callback to the logout request.
 */

const APP = 'https://crm-acme.global.substrat.test';

let issuers = 0;
let ISSUER: string;
let cfg: OidcRpConfig;
/** What this test's issuer advertises — `null` for one offering no RP-initiated logout. */
let endSessionEndpoint: string | null;
/** The refresh token this test's issuer hands back with the code, or null for none. */
let refreshToken: string | null;
/** The issuer's session the next sign-in is made from: its ID token's `sid`. */
let issuerSid: string;
/** The status this test's issuer answers its keys with. */
let keysStatus: number;

let privateKey: CryptoKey;
let jwks: { keys: object[] };

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] };
});

beforeEach(() => {
  // Per-case issuer: discovery is cached per issuer for the life of the isolate, so a
  // shared one would hand the second case the first case's metadata.
  ISSUER = `https://issuer-logout-${++issuers}.test`;
  cfg = {
    issuer: ISSUER,
    clientId: 'crm-acme',
    clientSecret: 'client-secret-1',
    sessionSecret: 'session-secret-000000000000000000000001',
  };
  endSessionEndpoint = `${ISSUER}/api/auth/oauth2/end-session`;
  refreshToken = null;
  issuerSid = 's-1';
  keysStatus = 200;

  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        ...(endSessionEndpoint ? { end_session_endpoint: endSessionEndpoint } : {}),
      });
    }
    if (url === `${ISSUER}/jwks`) return keysStatus === 200 ? Response.json(jwks) : new Response('', { status: keysStatus });
    if (url === `${ISSUER}/token`) {
      const nonce = new URLSearchParams(String(init?.body)).get('__nonce');
      const idToken = await new SignJWT({ nonce, sub: 'u-1', email: 'a@example.test', sid: issuerSid })
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience(cfg.clientId)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({ id_token: idToken, access_token: 'at-1', token_type: 'Bearer', ...(refreshToken ? { refresh_token: refreshToken } : {}) });
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  }) as typeof fetch);
});

afterEach(() => vi.unstubAllGlobals());

// Cast: the pinned workers-types Headers predates getSetCookie; node (where this runs) has it.
const setCookies = (res: Response): string[] =>
  (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];

/** Every Set-Cookie the response carries, as name → value (last write wins, as in a browser). */
function cookiesOf(res: Response): Map<string, string> {
  const jar = new Map<string, string>();
  for (const header of setCookies(res)) {
    const pair = header.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1)));
  }
  return jar;
}

/** The Set-Cookie headers for one cookie name, whole — attributes included. */
const named = (res: Response, name: string): string[] => setCookies(res).filter((c) => c.startsWith(`${name}=`));

/**
 * A full login through the provider, returning the response the browser gets back from
 * the callback. The nonce rides to the stubbed token endpoint through a spare form field
 * so the signed ID token can echo back the one the library itself minted.
 */
async function signIn(provider: ReturnType<typeof oidcRpAuthProvider>, held = ''): Promise<Response> {
  const login = await provider.handle(new Request(`${APP}/api/auth/login`, { headers: { cookie: held } }));
  const flow = cookiesOf(login).get(FLOW_COOKIE)!;
  const authorize = new URL(login.headers.get('location')!);
  const nonce = authorize.searchParams.get('nonce')!;

  const original = globalThis.fetch;
  vi.stubGlobal('fetch', ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== `${ISSUER}/token`) return original(input as RequestInfo, init);
    const body = new URLSearchParams(String(init?.body));
    body.set('__nonce', nonce);
    return original(input as RequestInfo, { ...init, body });
  }) as typeof fetch);

  const back = await provider.handle(
    new Request(`${APP}/api/auth/callback?code=c-1&state=${authorize.searchParams.get('state')}`, {
      headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}; ${held}` },
    }),
  );
  // The nonce is this round's alone: the next sign-in of the same test brings its own.
  vi.stubGlobal('fetch', original);
  expect(back.status).toBe(302);
  return back;
}

describe('federated logout', () => {
  it('hands the issuer the ID token from this login, so no confirmation is needed', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));
    const hint = jar.get(LOGOUT_HINT_COOKIE);
    expect(hint).toBeTruthy();

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: {
          cookie: `${SESSION_COOKIE}=${encodeURIComponent(jar.get(SESSION_COOKIE)!)}; ${LOGOUT_HINT_COOKIE}=${encodeURIComponent(hint!)}`,
        },
      }),
    );

    expect(out.status).toBe(302);
    const to = new URL(out.headers.get('location')!);
    expect(to.origin + to.pathname).toBe(`${ISSUER}/api/auth/oauth2/end-session`);
    expect(to.searchParams.get('id_token_hint')).toBe(hint);
    // Still both of the things the OP matches the request against.
    expect(to.searchParams.get('client_id')).toBe(cfg.clientId);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/`);
  });

  it('scopes the hint cookie to the logout path, so it rides one request and not every one', async () => {
    const back = await signIn(oidcRpAuthProvider(cfg));

    const header = named(back, LOGOUT_HINT_COOKIE)[0]!;
    expect(header).toContain('Path=/api/auth/logout');
    expect(header).toContain('HttpOnly');
    // Strict, not Lax: a Lax cookie IS sent on a top-level cross-site GET, which is
    // exactly the navigation a hostile page would use to skip the OP's confirmation.
    expect(header).toContain('SameSite=Strict');
    // The session cookie is the one that must reach every route, and it stays Lax —
    // the login callback is a cross-site navigation back from the issuer.
    const session = named(back, SESSION_COOKIE)[0]!;
    expect(session).toContain('Path=/');
    expect(session).toContain('SameSite=Lax');
  });

  it('clears the hint on the way out, on the path it was set with', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );

    // A Max-Age=0 whose path does not match the original deletes nothing, so the path is
    // the assertion — not merely that something was cleared.
    const cleared = named(out, LOGOUT_HINT_COOKIE)[0]!;
    expect(cleared).toContain('Path=/api/auth/logout');
    expect(cleared).toMatch(/Max-Age=0/);
  });

  it('still logs out when there is no hint — a session minted before this version', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));

    // The browser holds the session but not the hint: the OP will show its confirmation
    // page, which is correct, and the next login puts the hint back.
    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(jar.get(SESSION_COOKIE)!)}` },
      }),
    );

    expect(out.status).toBe(302);
    const to = new URL(out.headers.get('location')!);
    expect(to.origin + to.pathname).toBe(`${ISSUER}/api/auth/oauth2/end-session`);
    expect(to.searchParams.has('id_token_hint')).toBe(false);
  });

  it('gives the issuer one fixed URL for a per-request returnTo, and resumes there after', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));
    const path = '/invite/abc.def';

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated&returnTo=${encodeURIComponent(path)}`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );
    const to = new URL(out.headers.get('location')!);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/api/auth/logged-out`);
    const parked = named(out, LOGOUT_RETURN_COOKIE)[0]!;
    expect(parked).toContain(encodeURIComponent(path));
    expect(parked).toContain('Path=/api/auth/logged-out');
    expect(parked).toContain('HttpOnly');
    expect(parked).toContain('SameSite=Lax');

    const back = await provider.handle(
      new Request(`${APP}/api/auth/logged-out`, {
        headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent(path)}` },
      }),
    );
    expect(back.headers.get('location')).toBe(path);
    // Read once: a second visit to the route must not resume at the same place.
    const cleared = named(back, LOGOUT_RETURN_COOKIE)[0]!;
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).toContain('Path=/api/auth/logged-out');

    const evil = await provider.handle(
      new Request(`${APP}/api/auth/logged-out`, {
        headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent('//evil.test/x')}` },
      }),
    );
    expect(evil.headers.get('location')).toBe('/');
  });

  const CONTROL = ['/\t/evil.test', '/\n/evil.test', '/\r/evil.test', '/\x7f/evil.test', '/ok\nx', '/ok\tx'];

  it.each(CONTROL)('falls back to / for a control character in the return cookie: %j', async (value) => {
    const provider = oidcRpAuthProvider(cfg);
    const back = await provider.handle(
      new Request(`${APP}/api/auth/logged-out`, {
        headers: { cookie: `${LOGOUT_RETURN_COOKIE}=${encodeURIComponent(value)}` },
      }),
    );
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe('/');
  });

  it.each(CONTROL)('parks no cookie for a control character in returnTo: %j', async (value) => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));
    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated&returnTo=${encodeURIComponent(value)}`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );
    const to = new URL(out.headers.get('location')!);
    expect(to.searchParams.get('post_logout_redirect_uri')).toBe(`${APP}/`);
    expect(named(out, LOGOUT_RETURN_COOKIE).filter((c) => !c.includes('Max-Age=0'))).toEqual([]);
  });

  it('stays local when the issuer advertises no end-session endpoint', async () => {
    endSessionEndpoint = null;
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated&returnTo=/hej`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );

    expect(out.headers.get('location')).toBe('/hej');
    // …and the local sign-out happened anyway. The issuer's uptime is not allowed to
    // decide whether somebody is signed out HERE.
    expect(named(out, SESSION_COOKIE)[0]).toContain('Max-Age=0');
  });

  it('withholds the hint from a plaintext end-session endpoint, but still signs out', async () => {
    endSessionEndpoint = 'http://logout.test/end-session';
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );

    // The redirect still happens — it carries no secret, and the person is signed out
    // either way. What must not travel over plaintext is the signed assertion about who
    // they are, in a URL that also lands in history and `Referer`.
    const to = new URL(out.headers.get('location')!);
    expect(to.origin + to.pathname).toBe('http://logout.test/end-session');
    expect(to.searchParams.has('id_token_hint')).toBe(false);
    expect(to.searchParams.get('client_id')).toBe(cfg.clientId);
  });

  it('withholds the hint from a plaintext loopback endpoint an https issuer names', async () => {
    endSessionEndpoint = 'http://localhost:8879/logout';
    const provider = oidcRpAuthProvider(cfg);
    const hint = cookiesOf(await signIn(provider)).get(LOGOUT_HINT_COOKIE)!;
    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(hint)}` },
      }),
    );
    expect(new URL(out.headers.get('location')!).searchParams.has('id_token_hint')).toBe(false);
  });

  it('still sends the hint to a loopback endpoint — the dev issuer', async () => {
    // Plaintext loopback is for a loopback issuer only: the issuer here is the dev one.
    ISSUER = `http://localhost:${8800 + issuers}`;
    cfg = { ...cfg, issuer: ISSUER };
    endSessionEndpoint = `${ISSUER}/logout`;
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));
    const hint = jar.get(LOGOUT_HINT_COOKIE)!;

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout?federated`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(hint)}` },
      }),
    );

    expect(new URL(out.headers.get('location')!).searchParams.get('id_token_hint')).toBe(hint);
  });

  it('does not reach the issuer without ?federated', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const jar = cookiesOf(await signIn(provider));

    const out = await provider.handle(
      new Request(`${APP}/api/auth/logout`, {
        headers: { cookie: `${LOGOUT_HINT_COOKIE}=${encodeURIComponent(jar.get(LOGOUT_HINT_COOKIE)!)}` },
      }),
    );

    expect(out.headers.get('location')).toBe('/');
    // The hint is still cleared: a plain logout ends this app's session, and a hint that
    // outlived it would be the stale thing left over.
    expect(named(out, LOGOUT_HINT_COOKIE)[0]).toContain('Max-Age=0');
  });

  /**
   * A multi-surface install (K-26): the sign-in is shared across `crm.` and `eka.`, so
   * the hint has to be too — otherwise signing out from the surface you did not log in
   * through is exactly the case that still hits the confirmation page.
   */
  it('follows the session cookie across surfaces when a cookieDomain is configured', async () => {
    const DOMAIN = 'global.substrat.test';
    const provider = oidcRpAuthProvider({ ...cfg, cookieDomain: DOMAIN });
    const back = await signIn(provider);

    const hints = named(back, LOGOUT_HINT_COOKIE);
    expect(hints).toHaveLength(2);
    expect(hints.find((c) => c.includes(`Domain=${DOMAIN}`))).toBeTruthy();
    // …and the host-only twin is cleared, the same hygiene the session cookie gets: two
    // cookies of one name are distinct to a browser, and the host-only one would shadow.
    expect(hints.find((c) => !c.includes('Domain='))).toContain('Max-Age=0');

    const out = await provider.handle(new Request(`${APP}/api/auth/logout`));
    expect(named(out, LOGOUT_HINT_COOKIE).every((c) => c.includes('Max-Age=0'))).toBe(true);
  });
});

describe('the sign-in after a sign-out', () => {
  const MARKED = `${SIGNED_OUT_COOKIE}=1`;
  const promptOf = async (cookie: string, query = ''): Promise<string | null> => {
    const res = await oidcRpAuthProvider(cfg).handle(new Request(`${APP}/api/auth/login${query}`, { headers: { cookie } }));
    return new URL(res.headers.get('location')!).searchParams.get('prompt');
  };

  it('asks which account after either logout, and nothing of a first sign-in', async () => {
    for (const query of ['', '?federated']) {
      const out = await oidcRpAuthProvider(cfg).handle(new Request(`${APP}/api/auth/logout${query}`));
      expect(named(out, SIGNED_OUT_COOKIE)).toEqual([`${SIGNED_OUT_COOKIE}=1; Path=/; Max-Age=600; SameSite=Lax; Secure`]);
    }
    expect(await promptOf(MARKED)).toBe('select_account');
    expect(await promptOf(MARKED, '?prompt=login')).toBe('login');
    expect(await promptOf('')).toBeNull();
  });

  it('is over once somebody has signed in, on every surface the session is shared with', async () => {
    const DOMAIN = 'global.substrat.test';
    cfg = { ...cfg, cookieDomain: DOMAIN };
    const provider = oidcRpAuthProvider(cfg);
    const out = await provider.handle(new Request(`${APP}/api/auth/logout`));
    expect(named(out, SIGNED_OUT_COOKIE)).toEqual([expect.stringContaining(`Domain=${DOMAIN}`)]);
    const cleared = named(await signIn(provider, MARKED), SIGNED_OUT_COOKIE);
    expect(cleared).toEqual([expect.stringMatching(/Max-Age=0;.*Domain=global\.substrat\.test/)]);
    expect(named(await signIn(provider), SIGNED_OUT_COOKIE)).toEqual([]);
  });

  it.each([
    ['access_denied', 0],
    ['account_selection_required', 1],
  ])('after a callback with error=%s writes %i clears', async (error, clears) => {
    const back = await oidcRpAuthProvider(cfg).handle(new Request(`${APP}/api/auth/callback?error=${error}`, { headers: { cookie: MARKED } }));
    expect(named(back, SIGNED_OUT_COOKIE)).toHaveLength(clears);
  });
});

/**
 * #3145: a seeded preview's issuer is the control plane's persona issuer, and the studio shows the
 * preview in a cross-site frame, where a Lax or Strict cookie is never sent. Every cookie the login
 * and the logout write there is `SameSite=None; Secure; Partitioned`; the suite above holds the
 * Lax/Strict flags every other issuer keeps.
 */
describe('a persona issuer (seeded preview)', () => {
  it('writes the flow, session and hint cookies, and their clears, as None, Secure and Partitioned', async () => {
    ISSUER = `https://cp-${issuers}.test/persona/01JZ0000000000000000000${String(issuers).padStart(3, '0')}`;
    cfg = { ...cfg, issuer: ISSUER };
    const provider = oidcRpAuthProvider(cfg);
    const login = await provider.handle(new Request(`${APP}/api/auth/login`));
    const back = await signIn(provider);
    const out = await provider.handle(new Request(`${APP}/api/auth/logout`));
    const written = [
      ...named(login, FLOW_COOKIE),
      ...named(back, FLOW_COOKIE),
      ...named(back, SESSION_COOKIE),
      ...named(back, LOGOUT_HINT_COOKIE),
      ...named(out, SESSION_COOKIE),
      ...named(out, LOGOUT_HINT_COOKIE),
      ...named(out, SIGNED_OUT_COOKIE),
    ];
    expect(written).toHaveLength(7);
    for (const header of written) expect(header).toMatch(/; SameSite=None; Secure; Partitioned$/);
  });
});

/**
 * #3161: a master app keeps each session's refresh token server-side to act for the person at a
 * plugin later. The cookie carries a random `sid`, the store the token, and logout forgets it.
 */
describe('keeping a refresh token', () => {
  const memoryStore = () => {
    const rows = new Map<string, RefreshEntry>();
    const store: RefreshStore = {
      put: async (sid, entry) => void rows.set(sid, entry),
      get: async (sid) => rows.get(sid) ?? null,
      delete: async (sid) => void rows.delete(sid),
    };
    return { rows, store };
  };
  const sessionOf = (back: Response) => `${SESSION_COOKIE}=${encodeURIComponent(cookiesOf(back).get(SESSION_COOKIE)!)}`;

  it('asks for offline_access, keeps the token under the sid the session names, and never in a cookie', async () => {
    const { rows, store } = memoryStore();
    refreshToken = 'rt-secret';
    const provider = oidcRpAuthProvider({ ...cfg, refreshStore: store });
    const login = new URL((await provider.handle(new Request(`${APP}/api/auth/login`))).headers.get('location')!);
    expect(login.searchParams.get('scope')).toBe('openid email profile offline_access');
    expect(login.searchParams.get('prompt')).toBeNull();

    const back = await signIn(provider);
    expect(setCookies(back).join('\n')).not.toContain('rt-secret');
    const subject = await provider.resolve(new Headers({ cookie: sessionOf(back) }));
    expect(subject?.sid).toEqual(expect.any(String));
    expect([...rows]).toEqual([[subject!.sid, { sub: 'u-1', refreshToken: 'rt-secret' }]]);
  });

  it.each(['', '?federated'])('forgets the token at logout%s', async (query) => {
    const { rows, store } = memoryStore();
    refreshToken = 'rt-secret';
    const provider = oidcRpAuthProvider({ ...cfg, refreshStore: store });
    const back = await signIn(provider);
    expect(rows.size).toBe(1);
    await provider.handle(new Request(`${APP}/api/auth/logout${query}`, { headers: { cookie: sessionOf(back) } }));
    expect(rows.size).toBe(0);
  });

  it('with keepRefreshTokens false, keeps nothing new and still forgets a token kept before at logout (K-67)', async () => {
    const { rows, store } = memoryStore();
    refreshToken = 'rt-secret';
    const earlier = await signIn(oidcRpAuthProvider({ ...cfg, refreshStore: store }));
    expect(rows.size).toBe(1);
    const provider = oidcRpAuthProvider({ ...cfg, refreshStore: store, keepRefreshTokens: false });
    const login = new URL((await provider.handle(new Request(`${APP}/api/auth/login`))).headers.get('location')!);
    expect(login.searchParams.get('scope')).toBe('openid email profile');
    await signIn(provider);
    expect(rows.size).toBe(1);
    await provider.handle(new Request(`${APP}/api/auth/logout`, { headers: { cookie: sessionOf(earlier) } }));
    expect(rows.size).toBe(0);
  });

  it('asks for and keeps nothing without a store, and exposes no sid', async () => {
    refreshToken = 'rt-secret';
    const provider = oidcRpAuthProvider(cfg);
    const login = new URL((await provider.handle(new Request(`${APP}/api/auth/login`))).headers.get('location')!);
    expect([login.searchParams.get('scope'), login.searchParams.get('prompt')]).toEqual(['openid email profile', null]);
    const subject = await provider.resolve(new Headers({ cookie: sessionOf(await signIn(provider)) }));
    expect(subject).not.toHaveProperty('sid');
  });

  it('resolves a session minted before the store exactly as before, with no sid', async () => {
    const { store } = memoryStore();
    const env = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: cfg.clientId, OIDC_CLIENT_SECRET: cfg.clientSecret, SESSION_SECRET: cfg.sessionSecret };
    const old = `${SESSION_COOKIE}=${encodeURIComponent(await mintSession(env, { id: 'u-1', email: 'a@example.test' }))}`;
    const before = await oidcRpAuthProvider(cfg).resolve(new Headers({ cookie: old }));
    expect(before?.sub).toBe('u-1');
    expect(await oidcRpAuthProvider({ ...cfg, refreshStore: store }).resolve(new Headers({ cookie: old }))).toEqual(before);
    // And a session that does name a sid shows none once the app keeps no tokens.
    const minted = `${SESSION_COOKIE}=${encodeURIComponent(await mintSession(env, { id: 'u-1' }, 3600, 'sid-x'))}`;
    expect((await oidcRpAuthProvider({ ...cfg, refreshStore: store }).resolve(new Headers({ cookie: minted })))?.sid).toBe('sid-x');
    expect(await oidcRpAuthProvider(cfg).resolve(new Headers({ cookie: minted }))).not.toHaveProperty('sid');
    // And its logout touches nothing it does not have.
    const out = await oidcRpAuthProvider({ ...cfg, refreshStore: store }).handle(new Request(`${APP}/api/auth/logout`, { headers: { cookie: old } }));
    expect(out.status).toBe(302);
  });
});

/** The issuer tells this app a session ended there (OIDC Back-Channel Logout 1.0). */
describe('a logout the issuer posts', () => {
  const PATH = `${APP}/api/auth/backchannel-logout`;
  /** Ends exactly the sessions named by a recorded `sid`, or by a recorded `sub`. */
  const recorder = () => {
    const seen: Parameters<EndedSessions['record']>[0][] = [];
    const endedSessions: EndedSessions = {
      record: async (token) => void seen.push(token),
      endedBy: async (s) => seen.filter((t) => (t.sid ? t.sid === s.issuerSid : t.sub === s.sub)).map((t) => t.issuer),
    };
    return { seen, endedSessions };
  };
  const logoutToken = (claims: Record<string, unknown>) => {
    const iat = Math.floor(Date.now() / 1000);
    return new SignJWT({ events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, iat, exp: iat + 120, jti: 'j-1', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1', typ: 'logout+jwt' })
      .setIssuer(ISSUER)
      .setAudience(cfg.clientId)
      .sign(privateKey);
  };
  const post = (provider: ReturnType<typeof oidcRpAuthProvider>, ...tokens: string[]) =>
    provider.handle(new Request(PATH, { method: 'POST', body: new URLSearchParams(tokens.map((t) => ['logout_token', t])) }));
  const headersOf = (back: Response) => new Headers({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(cookiesOf(back).get(SESSION_COOKIE)!)}` });
  /** The same person, signed in from two sessions at the issuer. */
  const twoDevices = async (provider: ReturnType<typeof oidcRpAuthProvider>) => {
    const laptop = headersOf(await signIn(provider));
    issuerSid = 's-2';
    return { laptop, phone: headersOf(await signIn(provider)) };
  };

  it.each([
    ['one session', { sub: 'u-1', sid: 's-1' }, [undefined, 'u-1']],
    ['every session of the person', { sub: 'u-1' }, [undefined, undefined]],
  ])('ends %s, and forgets the refresh token of a session it ended', async (_name, claims, after) => {
    const rows = new Map<string, RefreshEntry>();
    const refreshStore: RefreshStore = {
      put: async (sid, entry) => void rows.set(sid, entry),
      get: async (sid) => rows.get(sid) ?? null,
      delete: async (sid) => void rows.delete(sid),
    };
    refreshToken = 'rt-secret';
    const { endedSessions } = recorder();
    const provider = oidcRpAuthProvider({ ...cfg, endedSessions, refreshStore });
    const { laptop, phone } = await twoDevices(provider);
    const subs = async () => [(await provider.resolve(laptop))?.sub, (await provider.resolve(phone))?.sub];
    expect(await subs()).toEqual(['u-1', 'u-1']);

    const res = await post(provider, await logoutToken(claims));
    expect([res.status, res.headers.get('cache-control'), await res.text()]).toEqual([200, 'no-store', '']);
    expect(await subs()).toEqual(after);
    expect(rows.size).toBe(after.filter(Boolean).length);
  });

  it.each<[string, () => Promise<string[]>]>([
    ['no token', async () => []],
    ['two tokens', async () => [await logoutToken({ sub: 'u-1' }), await logoutToken({ sub: 'u-2' })]],
    ['a token that is not one', async () => ['nonsense']],
    ['a token naming nobody', async () => [await logoutToken({})]],
  ])('refuses %s with a 400 and records nothing', async (_name, tokens) => {
    const { seen, endedSessions } = recorder();
    const res = await post(oidcRpAuthProvider({ ...cfg, endedSessions }), ...(await tokens()));
    expect([res.status, res.headers.get('cache-control')]).toEqual([400, 'no-store']);
    expect(await res.json()).toMatchObject({ status: 400, error: 'invalid_request' });
    expect(seen).toEqual([]);
  });

  it('answers 503, not a refusal, while the issuer\'s keys cannot be read', async () => {
    keysStatus = 500;
    const { seen, endedSessions } = recorder();
    expect((await post(oidcRpAuthProvider({ ...cfg, endedSessions }), await logoutToken({ sub: 'u-1' }))).status).toBe(503);
    expect(seen).toEqual([]);
  });

  it('asks for it again when it could not be recorded', async () => {
    const endedSessions: EndedSessions = { ...recorder().endedSessions, record: async () => { throw new Error('storage'); } };
    const res = await post(oidcRpAuthProvider({ ...cfg, endedSessions }), await logoutToken({ sub: 'u-1' }));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('storage');
  });

  it('has no address on an app that records none, nor for a GET', async () => {
    expect((await post(oidcRpAuthProvider(cfg), await logoutToken({ sub: 'u-1' }))).status).toBe(404);
    expect((await oidcRpAuthProvider({ ...cfg, endedSessions: recorder().endedSessions }).handle(new Request(PATH))).status).toBe(404);
  });
});
