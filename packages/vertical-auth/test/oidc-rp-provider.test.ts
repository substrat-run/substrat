import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { mintSession, SESSION_COOKIE, FLOW_COOKIE } from '@substrat-run/oidc-rp';
import { oidcRpAuthProvider, verifiedEmailOf, type OidcRpConfig } from '../src/oidc-rp-provider.js';
import type { AuthSubject } from '../src/provider.js';

/**
 * The RP `AuthProvider` end-to-end against a STUBBED issuer: discovery, the authorize
 * redirect (PKCE + state + nonce in a signed flow cookie), the callback's code→token
 * exchange with a real RS256-signed ID token verified against the stub's JWKS, and
 * session resolution. This is the security-critical path of vertical-auth-detach.md
 * §2.3 — the same flow every hosted vertical will run, exercised without a worker.
 */

const ISSUER = 'https://issuer.test';
const APP = 'https://meridian-acme.global.substrat.test';

const cfg: OidcRpConfig = {
  issuer: ISSUER,
  clientId: 'meridian-acme',
  clientSecret: 'client-secret-1',
  sessionSecret: 'session-secret-000000000000000000000001',
};

let privateKey: CryptoKey;
let jwks: { keys: object[] };
/** The next ID-token claims the stub token endpoint will sign and return. */
let nextClaims: Record<string, unknown> = {};
/** Every form body the token endpoint received, for asserting PKCE/code wiring. */
let tokenRequests: URLSearchParams[] = [];

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey as CryptoKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] };

  // The issuer, as a fetch stub: discovery + JWKS + token endpoint. `oidc-rp` reaches
  // everything through global fetch, so this is the entire fake.
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (url === `${ISSUER}/jwks`) return Response.json(jwks);
    if (url === `${ISSUER}/token`) {
      tokenRequests.push(new URLSearchParams(String(init?.body)));
      const idToken = await new SignJWT(nextClaims)
        .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setIssuer(ISSUER)
        .setAudience(cfg.clientId)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({ id_token: idToken, access_token: 'at', token_type: 'Bearer' });
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  }) as typeof fetch);
});

afterEach(() => {
  tokenRequests = [];
});

// Cast: the pinned workers-types Headers predates getSetCookie; node (where this runs) has it.
const setCookies = (res: Response): string[] =>
  (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
const cookieValue = (cookies: string[], name: string): string | undefined => {
  const hit = cookies.find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.split(';')[0]!.slice(name.length + 1)) : undefined;
};

describe('oidcRpAuthProvider', () => {
  it('login redirects to the issuer with PKCE, state, nonce and the callback redirect_uri', async () => {
    const res = await oidcRpAuthProvider(cfg).handle(new Request(`${APP}/api/auth/login?returnTo=/admin`));
    expect(res.status).toBe(302);
    const u = new URL(res.headers.get('location')!);
    expect(u.origin).toBe(ISSUER);
    expect(u.pathname).toBe('/authorize');
    expect(u.searchParams.get('client_id')).toBe(cfg.clientId);
    expect(u.searchParams.get('redirect_uri')).toBe(`${APP}/api/auth/callback`);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toBeTruthy();
    expect(u.searchParams.get('state')).toBeTruthy();
    expect(u.searchParams.get('nonce')).toBeTruthy();
    expect(cookieValue(setCookies(res), FLOW_COOKIE)).toBeTruthy();
  });

  it('callback exchanges the code, verifies the ID token, and sets the session cookie', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const login = await provider.handle(new Request(`${APP}/api/auth/login?returnTo=/admin`));
    const authorize = new URL(login.headers.get('location')!);
    const flow = cookieValue(setCookies(login), FLOW_COOKIE)!;

    nextClaims = {
      sub: 'user-77',
      email: 'pat@acme.test',
      name: 'Pat',
      nonce: authorize.searchParams.get('nonce'),
    };
    const cb = await provider.handle(
      new Request(`${APP}/api/auth/callback?code=c0de&state=${authorize.searchParams.get('state')}`, {
        headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}` },
      }),
    );
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/admin');
    const session = cookieValue(setCookies(cb), SESSION_COOKIE);
    expect(session).toBeTruthy();
    // The exchange carried the PKCE verifier matching login's challenge, and the secret.
    const tokenReq = tokenRequests[0]!;
    expect(tokenReq.get('code')).toBe('c0de');
    expect(tokenReq.get('code_verifier')).toBeTruthy();
    expect(tokenReq.get('client_secret')).toBe(cfg.clientSecret);

    // …and the minted session RESOLVES to the issuer's subject.
    const subject = await provider.resolve(new Headers({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(session!)}` }));
    expect(subject).toEqual({ sub: 'user-77', email: 'pat@acme.test', name: 'Pat', expiresAt: expect.any(String) });
  });

  it('callback with a WRONG state fails opaquely — no session, redirect to the error page', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const login = await provider.handle(new Request(`${APP}/api/auth/login`));
    const flow = cookieValue(setCookies(login), FLOW_COOKIE)!;
    const cb = await provider.handle(
      new Request(`${APP}/api/auth/callback?code=c0de&state=forged`, {
        headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}` },
      }),
    );
    expect(cb.status).toBe(302);
    // A forged state names no flow of ours, so its `returnTo` is not trusted: the page is `/`.
    expect(cb.headers.get('location')).toBe('/?error=auth&auth_error=invalid_state');
    expect(cookieValue(setCookies(cb), SESSION_COOKIE)).toBeUndefined();
  });

  /**
   * #4640: a sign-in the issuer refused comes back to the page it started from, marked with a code
   * the page can put in words. The code is one of ours: an issuer's own error text never reaches
   * the page, and a code we do not know is `failed`. The page is the flow's own signed `returnTo`,
   * read only when the state matches, so a crafted callback cannot pick it.
   */
  it.each([
    ['access_denied', '/lists?x=1#/list/5', '/lists?x=1&error=auth&auth_error=access_denied#/list/5'],
    ['login_required', '/admin', '/admin?error=auth&auth_error=login_required'],
    ['<b>x</b>', '/admin', '/admin?error=auth&auth_error=failed'],
  ])('callback with error=%s returns to the flow’s page with auth_error', async (error, returnTo, location) => {
    const provider = oidcRpAuthProvider(cfg);
    const login = await provider.handle(new Request(`${APP}/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`));
    const state = new URL(login.headers.get('location')!).searchParams.get('state')!;
    const flow = cookieValue(setCookies(login), FLOW_COOKIE)!;
    const q = new URLSearchParams({ error, error_description: '<img src=x onerror=alert(1)>', state });
    const cb = await provider.handle(
      new Request(`${APP}/api/auth/callback?${q}`, { headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}` } }),
    );
    expect(cb.headers.get('location')).toBe(location);
    expect(cookieValue(setCookies(cb), SESSION_COOKIE)).toBeUndefined();
  });

  it('callback with an issuer error and a state that is not the flow’s lands on `/`', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const login = await provider.handle(new Request(`${APP}/api/auth/login?returnTo=/admin`));
    const flow = cookieValue(setCookies(login), FLOW_COOKIE)!;
    const cb = await provider.handle(
      new Request(`${APP}/api/auth/callback?error=access_denied&state=forged`, {
        headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}` },
      }),
    );
    expect(cb.headers.get('location')).toBe('/?error=auth&auth_error=access_denied');
  });

  it('resolve rejects a session signed with a DIFFERENT instance secret (no cross-instance reuse)', async () => {
    const otherEnv = {
      OIDC_ISSUER: ISSUER,
      OIDC_CLIENT_ID: cfg.clientId,
      OIDC_CLIENT_SECRET: cfg.clientSecret,
      SESSION_SECRET: 'a-different-tenant-secret-000000000000',
    };
    const forged = await mintSession(otherEnv, { id: 'user-77', email: 'pat@acme.test' });
    const subject = await oidcRpAuthProvider(cfg).resolve(
      new Headers({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(forged)}` }),
    );
    expect(subject).toBeNull();
  });

  /**
   * `email_verified` reaches `AuthSubject` unchanged, absence included (#1359).
   *
   * An invite is addressed to a person by address, and this field is what a gate on that
   * would eventually read — so what matters is that the provider transports the issuer's
   * three states rather than flattening them. Nothing here decides anything: `false` and
   * "the issuer said nothing" arrive distinguishable, and stay that way.
   */
  it('resolve says when the session expires (#938): a live socket opened on it ends then', async () => {
    const before = Date.now();
    const session = await mintSession(
      { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: cfg.clientId, OIDC_CLIENT_SECRET: cfg.clientSecret, SESSION_SECRET: cfg.sessionSecret },
      { id: 'user-77', email: 'pat@acme.test' },
      600,
    );
    const subject = await oidcRpAuthProvider(cfg).resolve(
      new Headers({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}` }),
    );
    const expiresAt = Date.parse(subject!.expiresAt!);
    // The session's own exp, to the second it was minted with.
    expect(expiresAt).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000 + 600_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 600_000);
  });

  for (const [label, emailVerified] of [
    ['asserted true', true],
    ['asserted false', false],
    // A session minted before the field existed is byte-identical to this one, so this is
    // also the seven-day rollout window every live session is in.
    ['not asserted at all', undefined],
  ] as const) {
    it(`resolve surfaces email_verified ${label}`, async () => {
      const session = await mintSession(
        { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: cfg.clientId, OIDC_CLIENT_SECRET: cfg.clientSecret, SESSION_SECRET: cfg.sessionSecret },
        { id: 'user-77', email: 'pat@acme.test', name: 'Pat', emailVerified },
      );
      const subject = await oidcRpAuthProvider(cfg).resolve(
        new Headers({ cookie: `${SESSION_COOKIE}=${encodeURIComponent(session)}` }),
      );
      expect(subject?.emailVerified).toBe(emailVerified);
      // The address is unaffected either way — an unverified address is still a valid
      // authentication, it is only not proof of being someone by address.
      expect(subject?.email).toBe('pat@acme.test');
    });
  }

  it('logout clears the session cookie and honors a same-origin returnTo only', async () => {
    const provider = oidcRpAuthProvider(cfg);
    const out = await provider.handle(new Request(`${APP}/api/auth/logout?returnTo=/bye`));
    expect(out.status).toBe(302);
    expect(out.headers.get('location')).toBe('/bye');
    expect(setCookies(out).find((c) => c.startsWith(`${SESSION_COOKIE}=`))).toContain('Max-Age=0');
    const evil = await provider.handle(new Request(`${APP}/api/auth/logout?returnTo=https://evil.test/x`));
    expect(evil.headers.get('location')).toBe('/');
  });

  it('answers other /api/auth/* paths with JSON 404 pointing at the issuer', async () => {
    const res = await oidcRpAuthProvider(cfg).handle(
      new Request(`${APP}/api/auth/sign-up/email`, { method: 'POST' }),
    );
    expect(res.status).toBe(404);
    expect(((await res.json()) as { issuer: string }).issuer).toBe(ISSUER);
  });
});

/**
 * The multi-surface shared session (K-26 + cookie-domain.ts): with `cookieDomain`
 * configured, the session cookie is set with `Domain=…` so every sibling surface
 * (`crm.`, `eka.`, …) shares the login — plus the host-only hygiene that keeps a stale
 * pre-config cookie from shadowing it.
 */
describe('oidcRpAuthProvider with cookieDomain', () => {
  const DOMAIN = 'global.substrat.test'; // the parent of APP's hostname
  const domainCfg: OidcRpConfig = { ...cfg, cookieDomain: DOMAIN };

  /** All Set-Cookie values for one cookie name (the domain + host-only pair). */
  const named = (res: Response, name: string): string[] =>
    setCookies(res).filter((c) => c.startsWith(`${name}=`));

  async function completeCallback(provider: ReturnType<typeof oidcRpAuthProvider>): Promise<Response> {
    const login = await provider.handle(new Request(`${APP}/api/auth/login`));
    const authorize = new URL(login.headers.get('location')!);
    const flow = cookieValue(setCookies(login), FLOW_COOKIE)!;
    nextClaims = { sub: 'user-77', nonce: authorize.searchParams.get('nonce') };
    return provider.handle(
      new Request(`${APP}/api/auth/callback?code=c0de&state=${authorize.searchParams.get('state')}`, {
        headers: { cookie: `${FLOW_COOKIE}=${encodeURIComponent(flow)}` },
      }),
    );
  }

  it('callback sets the session cookie domain-wide and clears the host-only shadow', async () => {
    const cb = await completeCallback(oidcRpAuthProvider(domainCfg));
    const sessions = named(cb, SESSION_COOKIE);
    expect(sessions).toHaveLength(2);
    const domainSet = sessions.find((c) => c.includes(`Domain=${DOMAIN}`))!;
    expect(domainSet).toBeTruthy();
    expect(domainSet).not.toContain('Max-Age=0');
    const hostClear = sessions.find((c) => !c.includes('Domain='))!;
    expect(hostClear).toContain('Max-Age=0');
    // The flow cookie stays HOST-ONLY — the code flow begins and ends on one hostname.
    expect(named(cb, FLOW_COOKIE)[0]).not.toContain('Domain=');
  });

  it('logout clears BOTH the domain-wide and host-only variants', async () => {
    const out = await oidcRpAuthProvider(domainCfg).handle(new Request(`${APP}/api/auth/logout`));
    const sessions = named(out, SESSION_COOKIE);
    expect(sessions).toHaveLength(2);
    expect(sessions.every((c) => c.includes('Max-Age=0'))).toBe(true);
    expect(sessions.some((c) => c.includes(`Domain=${DOMAIN}`))).toBe(true);
    expect(sessions.some((c) => !c.includes('Domain='))).toBe(true);
  });

  it('a domain that does not cover the request host degrades to host-only — never broken sign-in', async () => {
    const cb = await completeCallback(oidcRpAuthProvider({ ...cfg, cookieDomain: 'unrelated.test' }));
    const sessions = named(cb, SESSION_COOKIE);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toContain('Domain=');
    expect(cb.headers.get('location')).toBe('/');
  });

  it('expires previously issued platform-domain session and logout-hint cookies', async () => {
    const rejected = { ...cfg, cookieDomain: DOMAIN, platformBaseDomains: ['substrat.test'] };
    const oldSession = await mintSession({
      OIDC_ISSUER: cfg.issuer, OIDC_CLIENT_ID: cfg.clientId,
      OIDC_CLIENT_SECRET: cfg.clientSecret, SESSION_SECRET: cfg.sessionSecret,
    }, { id: 'old-user' });
    expect(await oidcRpAuthProvider(rejected).resolve(new Headers({ cookie: `${SESSION_COOKIE}=${oldSession}` })))
      .toBeNull();
    const cb = await completeCallback(oidcRpAuthProvider(rejected));
    const sessions = named(cb, SESSION_COOKIE);
    expect(sessions).toHaveLength(2);
    expect(sessions.find((c) => c.includes(`Domain=${DOMAIN}`))).toContain('Max-Age=0');
    expect(sessions.find((c) => !c.includes('Domain='))).not.toContain('Max-Age=0');
    const fresh = cookieValue(sessions, SESSION_COOKIE)!;
    expect((await oidcRpAuthProvider(rejected).resolve(new Headers({ cookie: `${SESSION_COOKIE}=${fresh}` })))?.sub)
      .toBe('user-77');
    const logout = await oidcRpAuthProvider(rejected).handle(new Request(`${APP}/api/auth/logout`));
    expect(named(logout, SESSION_COOKIE).find((c) => c.includes(`Domain=${DOMAIN}`)))
      .toContain('Max-Age=0');
    expect(setCookies(logout).find((c) => c.startsWith('sb_oidc_idt=') && c.includes(`Domain=${DOMAIN}`)))
      .toContain('Max-Age=0');
  });
});

describe('verifiedEmailOf (K-61)', () => {
  const subject = (over: Partial<AuthSubject>): AuthSubject => ({
    sub: 'dev|ann', email: 'Ann@Example.com', name: null, emailVerified: true, ...over,
  });

  it('answers the verified address, in the issuer\'s spelling', () => {
    expect(verifiedEmailOf(subject({}))).toBe('Ann@Example.com');
  });

  it.each([
    ['nobody signed in', null],
    ['an address the issuer did not verify', subject({ emailVerified: false })],
    ['a session with no claim', subject({ emailVerified: undefined })],
    ['no address', subject({ email: null })],
    ['a delegated token', subject({ delegation: { actor: 'other-app', scope: [] } })],
  ])('is null for %s', (_label, who) => {
    expect(verifiedEmailOf(who)).toBeNull();
  });
});
