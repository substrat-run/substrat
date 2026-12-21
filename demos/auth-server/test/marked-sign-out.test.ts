import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { SESSION_COOKIE, SIGNED_OUT_COOKIE } from '@substrat-run/oidc-rp';
import { oidcRpAuthProvider } from '@substrat-run/vertical-auth/oidc-rp-provider';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import { genericProvidersFrom, trustedProvidersFrom, type ProviderRow } from '../src/providers.js';
import type { SignInPolicy } from '../src/sign-in-policy.js';

/**
 * Signing out and in again, with the real relying party against this issuer: the first visit, the
 * sign-out, and the visit after it, which now carries `prompt=select_account`.
 *
 * An app and the issuer are deployed apart, so the prompt reaches whichever issuer is live. What
 * is held here is the round trip and not what the upstream is asked, which is why the suite
 * passes unchanged on an issuer that never tells its upstream (0.1.527): the person gets in, with
 * one trip to the upstream per sign-in and no loop.
 */

/** One per case: a relying party caches an issuer's signing keys, and each case makes its own. */
let port = 8800;
let ISSUER: string;
const APP = 'http://localhost:9998';
const ACME = 'https://id.acme.test';
const PERSON = { email: 'dana@acme.test', password: 'dana-password', name: 'Dana' };
const ACME_DISCOVERY = {
  issuer: ACME,
  authorization_endpoint: `${ACME}/authorize`,
  token_endpoint: `${ACME}/token`,
  userinfo_endpoint: `${ACME}/userinfo`,
  jwks_uri: `${ACME}/jwks.json`,
};
const ACME_ROW: ProviderRow = {
  provider_id: 'acme', client_id: 'acme-client-id', client_secret: 'acme-secret', tenant_id: null,
  issuer: ACME, label: 'Acme SSO', endpoints: JSON.stringify(ACME_DISCOVERY),
  allow_signup: 1, trust_email: 1, disabled: 0, updated_at: 1,
};

let db: Database.Database;
let policy: SignInPolicy | undefined;
let rp: ReturnType<typeof oidcRpAuthProvider>;

const auth = (): Auth =>
  buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ISSUER,
    trustedOrigins: [ISSUER],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
    genericProviders: genericProvidersFrom([ACME_ROW]),
    trustedProviders: trustedProvidersFrom([ACME_ROW]),
    signInPolicyFor: () => policy,
    straightThroughFor: () => (policy?.password === false ? 'acme' : undefined),
  });
const issuer = (request: unknown): Promise<Response> => auth().handler(request as never);

/** One person's browser: a cookie jar per origin, and every redirect followed until a page. */
class Browser {
  private jars = new Map<string, Map<string, string>>();
  /** Each authorize request the app sent the issuer, and how often the upstream was visited. */
  prompts: (string | null)[] = [];
  upstreamVisits = 0;

  cookie(origin: string, name: string): string | undefined {
    return this.jars.get(origin)?.get(name);
  }

  /** Lose the issuer's session, as `?federated` leaves the browser. */
  forget(origin: string): void {
    this.jars.delete(origin);
  }

  async send(url: URL, init: ConstructorParameters<typeof Request>[1] = { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }): Promise<Response> {
    const jar = this.jars.get(url.origin) ?? new Map<string, string>();
    this.jars.set(url.origin, jar);
    const headers = new Headers(init.headers);
    headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const request = new Request(url, { ...init, headers });
    const res = (url.origin === APP ? await rp.handle(request as never) : await issuer(request)) as Response;
    for (const header of res.headers.getSetCookie()) {
      const pair = header.split(';')[0]!;
      const name = pair.slice(0, pair.indexOf('='));
      if (/max-age=0\b/i.test(header)) jar.delete(name);
      else jar.set(name, pair.slice(name.length + 1));
    }
    return res;
  }

  /** Where a click on `start` ends: the first page that is not a redirect route. */
  async follow(start: string): Promise<URL> {
    let url = new URL(start);
    for (let hop = 0; hop < 15; hop++) {
      if (url.origin === ACME) {
        // The upstream's own session is still there, so it answers at once.
        this.upstreamVisits++;
        url = new URL(`${ISSUER}/api/auth/callback/acme?code=upstream-code&state=${url.searchParams.get('state')}`);
      }
      if (!url.pathname.startsWith('/api/auth/')) return url;
      if (url.pathname === '/api/auth/oauth2/authorize') this.prompts.push(url.searchParams.get('prompt'));
      const res = await this.send(url);
      const location = res.headers.get('location');
      if (!location) throw new Error(`${url.pathname} answered ${res.status}, not a redirect`);
      url = new URL(location, url);
    }
    throw new Error(`still redirecting at ${url}`);
  }
}

beforeEach(async () => {
  ISSUER = `http://localhost:${++port}`;
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  policy = undefined;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === `${ACME}/.well-known/openid-configuration`) return Response.json(ACME_DISCOVERY);
    if (request.url === ACME_DISCOVERY.token_endpoint) return Response.json({ access_token: 'at', token_type: 'Bearer', expires_in: 3600 });
    if (request.url === ACME_DISCOVERY.userinfo_endpoint) {
      return Response.json({ sub: 'acme-1', email: PERSON.email, email_verified: true, name: PERSON.name });
    }
    if (request.url.startsWith(ISSUER)) return issuer(request);
    throw new Error(`unexpected fetch in test: ${request.url}`);
  });
  const registered = await issuer(
    new Request(`${ISSUER}/api/auth/oauth2/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [`${APP}/api/auth/callback`], client_name: 'App', application_type: 'native', token_endpoint_auth_method: 'client_secret_post' }),
    }),
  );
  const client = (await registered.json()) as { client_id: string; client_secret: string };
  db.prepare('UPDATE oauth_client SET skip_consent = 1, enable_end_session = 1, post_logout_redirect_uris = ? WHERE client_id = ?')
    .run(JSON.stringify([`${APP}/`]), client.client_id);
  rp = oidcRpAuthProvider({
    issuer: ISSUER,
    clientId: client.client_id,
    clientSecret: client.client_secret,
    sessionSecret: 'session-secret-000000000000000000000001',
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('signing in again after a sign-out', () => {
  it.each(['still holds its session', 'has ended its session too'])('completes past the login screen, for an application with one provider, when the issuer %s', async (state) => {
    policy = { providers: ['acme'], password: false };
    const browser = new Browser();
    expect((await browser.follow(`${APP}/api/auth/login`)).href).toBe(`${APP}/`);
    expect((await browser.follow(`${APP}/api/auth/logout`)).href).toBe(`${APP}/`);
    if (state === 'has ended its session too') browser.forget(ISSUER);
    expect(browser.cookie(APP, SESSION_COOKIE)).toBeUndefined();
    expect(browser.cookie(APP, SIGNED_OUT_COOKIE)).toBe('1');

    expect((await browser.follow(`${APP}/api/auth/login?returnTo=/orders`)).href).toBe(`${APP}/orders`);
    expect(browser.cookie(APP, SESSION_COOKIE)).toBeTruthy();
    expect(browser.cookie(APP, SIGNED_OUT_COOKIE)).toBeUndefined();
    // The first visit asked for nothing; each sign-in took one trip to the upstream.
    expect(browser.prompts[0]).toBeNull();
    expect(browser.prompts[1]).toBe('select_account');
    expect(browser.upstreamVisits).toBe(2);
  });

  it('completes on the login screen, for an application with a password', async () => {
    await auth().api.signUpEmail({ body: PERSON });
    db.prepare('UPDATE user SET email_verified = 1').run();
    const browser = new Browser();
    const signIn = async (): Promise<string> => {
      const screen = await browser.follow(`${APP}/api/auth/login`);
      expect(screen.pathname).toBe('/login');
      const res = await browser.send(new URL(`${ISSUER}/api/auth/sign-in/email`), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'sec-fetch-mode': 'cors', origin: ISSUER },
        body: JSON.stringify({ email: PERSON.email, password: PERSON.password, oauth_query: screen.search.slice(1) }),
      });
      expect(res.status).toBe(200);
      const { url } = (await res.json()) as { url: string };
      return (await browser.follow(new URL(url, ISSUER).href)).href;
    };
    expect(await signIn()).toBe(`${APP}/`);
    // A local sign-out leaves the issuer's session, which would have answered for the person.
    expect((await browser.follow(`${APP}/api/auth/logout`)).href).toBe(`${APP}/`);
    expect(await signIn()).toBe(`${APP}/`);
    expect(browser.cookie(APP, SIGNED_OUT_COOKIE)).toBeUndefined();
    expect(browser.prompts).toContain('select_account');
  });
});
