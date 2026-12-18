import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth, withoutLogoutConfirmation, type Auth } from '../src/auth.js';
import { createAdminApi } from '../src/admin-api.js';
import {
  assertSignInPolicy,
  clientSignIn,
  clientStraightThrough,
  effectiveSignIn,
  policyAdmits,
  readSignInPolicy,
  resolveSignInRoute,
  sanitizeSignInPolicy,
  type SignInPolicy,
  signInMethodOfPath,
  straightThroughProvider,
} from '../src/sign-in-policy.js';
import {
  genericProvidersFrom,
  publicProvidersFrom,
  readProviders,
  socialProvidersFrom,
  trustedProvidersFrom,
} from '../src/providers.js';
import type { SqlExec } from '../src/introspect.js';
import type { SessionSubject } from '../src/do-contract.js';

/**
 * Per-client sign-in policy (`src/sign-in-policy.ts`) — "this application accepts Microsoft
 * and nothing else", said per relying party.
 *
 * The suite is split the way the feature is, because the halves make different promises:
 *
 *  1. **The policy is ENFORCED, not drawn.** A session established a way the client does not
 *     accept must not become an authorization code for it — however it was made, and whether
 *     it arrives at `/oauth2/authorize` by navigation or by a sign-in resuming one. These
 *     cases drive the REAL plugin, because the guarantee is entirely about what
 *     `oauthProvider` does with the request afterwards; a mock of it would assert our own
 *     opinion back at us.
 *  2. **The stamp is what makes the check possible.** `account` records which providers a
 *     user has ever linked; only `session.sign_in_provider` records the one they used just
 *     now, and it is written by the same `buildAuth` config both runtimes share.
 *
 * The pure functions are pinned separately, most of all the ones whose failure is silent: an
 * unstamped session admitted, or a policy that permits nothing being stored rather than
 * refused.
 */

const ORIGIN = 'http://localhost:8877';
const ADMIN = { email: 'admin@auth.test', password: 'admin-demo-pass', name: 'Demo Admin' };
const RP_REDIRECT = 'http://localhost:9999/cb';

let db: Database.Database;
let sql: SqlExec;
let auth: Auth;
let api: ReturnType<typeof createAdminApi>;

function sqlExecOf(database: Database.Database): SqlExec {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = database.prepare(query);
      if (!stmt.reader) {
        stmt.run(...(bindings as []));
        return { columnNames: [], toArray: () => [], raw: () => [][Symbol.iterator]() };
      }
      const objects = stmt.all(...(bindings as [])) as Record<string, unknown>[];
      return {
        columnNames: stmt.columns().map((c) => c.name),
        toArray: () => objects,
        raw: () => (stmt.raw(true).all(...(bindings as [])) as unknown[][]).values(),
      };
    },
  };
}

function call(path: string, init?: RequestInit): Promise<Response> {
  return auth.handler(new Request(`${ORIGIN}${path}`, init) as never);
}

/** A top-level browser navigation (the plugin answers these with a 302). */
const NAVIGATE = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } as const;
/** What the SPA's `authClient` sends: an ordinary same-origin `fetch`. */
const FROM_FETCH = { 'content-type': 'application/json', 'sec-fetch-mode': 'cors' } as const;

function cookiesFrom(...responses: Response[]): string {
  return responses
    .flatMap((res) => res.headers.getSetCookie())
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

async function signInAs(who: { email: string; password: string }): Promise<string> {
  const res = await call('/api/auth/sign-in/email', {
    method: 'POST',
    headers: FROM_FETCH,
    body: JSON.stringify(who),
  });
  expect(res.status).toBe(200);
  return cookiesFrom(res);
}

/** Register a client through the dashboard's own path, with its policy riding along. */
async function register(name: string, cookie: string, metadata?: Record<string, unknown>): Promise<string> {
  const res = await api.request('http://localhost/clients', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [RP_REDIRECT],
      application_type: 'native',
      ...(metadata ? { metadata } : {}),
    }),
  });
  expect(res.status).toBeLessThan(300);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function pkceChallenge(): Promise<string> {
  const base64url = (bytes: ArrayBuffer): string =>
    btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  return base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
}

async function authorize(clientId: string, cookie: string, extra: Record<string, string> = {}, fetchHeaders: Record<string, string> = NAVIGATE): Promise<Response> {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: RP_REDIRECT,
    scope: 'openid profile',
    state: 'st',
    code_challenge: await pkceChallenge(),
    code_challenge_method: 'S256',
    ...extra,
  });
  return call(`/api/auth/oauth2/authorize?${q.toString()}`, { headers: { ...fetchHeaders, cookie } });
}

/** Where a 302 went — the path alone, which is the thing each case is about. */
function landedOn(res: Response): string {
  expect(res.status).toBe(302);
  const location = res.headers.get('location') ?? '';
  return location.split('?')[0] ?? '';
}

/**
 * Better Auth over the CURRENT provider rows, as both runtimes rebuild it per request — so a
 * test that saves an upstream mid-way gets an issuer that offers it.
 */
function rebuild(overrides: Partial<Parameters<typeof buildAuth>[0]> = {}): Auth {
  const rows = readProviders(sql);
  return buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
    socialProviders: socialProvidersFrom(rows),
    genericProviders: genericProvidersFrom(rows),
    trustedProviders: trustedProvidersFrom(rows),
    // The wiring both runtimes do (`auth-do.ts`, `server.ts`): the policy is read from the
    // registry per request, so a client narrowed a moment ago decides the next authorize.
    signInPolicyFor: (clientId) => readSignInPolicy(sql, clientId),
    straightThroughFor: (clientId) => clientStraightThrough(sql, clientId, () => publicProvidersFrom(readProviders(sql))),
    ...overrides,
  });
}

beforeEach(async () => {
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  auth = rebuild();
  const created = await auth.api.signUpEmail({ body: ADMIN });
  db.prepare("UPDATE user SET role = 'admin', email_verified = 1 WHERE id = ?").run(created.user.id);
  const session = (headers: Headers): Promise<SessionSubject | null> =>
    auth.api.getSession({ headers: headers as never }).then((s) => {
      const u = s?.user as { id: string; email?: string; name?: string; role?: string } | undefined;
      return u ? { sub: u.id, email: u.email ?? null, name: u.name ?? null, role: u.role ?? null } : null;
    });
  api = createAdminApi({
    sql,
    session,
    effectiveCfg: () => ({}),
    auth: () => auth.api as never,
    // Only the console's lock-out guard reads this (`src/console-client.ts`), which no
    // case here exercises — so the issuer's own enabled upstreams are the honest answer.
    offeredProviders: () => publicProvidersFrom(readProviders(sql)),
    // No case here imports users, the one caller that needs a real transaction.
    transaction: (fn) => fn(),
  });
});

describe('the session records HOW it was established', () => {
  it('stamps a password sign-in — and a sign-UP, which mints one too', async () => {
    await signInAs(ADMIN);
    const rows = db.prepare('SELECT sign_in_provider FROM session ORDER BY created_at').all() as {
      sign_in_provider: string | null;
    }[];
    // Two sessions: the admin's `signUpEmail` in `beforeEach` (which signs in on success) and
    // the sign-in just now. Both are password sign-ins, and BOTH are stamped — a sign-up that
    // left its session unstamped would fail closed at the first restricted client someone was
    // sent to straight after creating their account.
    expect(rows.map((r) => r.sign_in_provider)).toEqual(['password', 'password']);
  });

  it('names every path a session can be minted on, and nothing else', () => {
    expect(signInMethodOfPath('/sign-in/email')).toBe('password');
    expect(signInMethodOfPath('/sign-up/email')).toBe('password');
    // The verification link signs in only while REQUIRE_EMAIL_VERIFICATION is on, for a password account.
    expect(signInMethodOfPath('/verify-email')).toBe('password');
    // THE SHAPE A HOOK IS ACTUALLY HANDED: Better Auth registers one parameterized route for
    // every upstream, so the path is the pattern and the provider is in `params`. The cases
    // below this one are the literal spelling, kept because a route need not be a pattern —
    // but it was the only shape asserted here, and the shape that occurs stamped `null`.
    expect(signInMethodOfPath('/callback/:id', { id: 'microsoft' })).toBe('microsoft');
    expect(signInMethodOfPath('/oauth2/callback/:providerId', { providerId: 'okta' })).toBe('okta');
    // A pattern is not its own answer: no parameter, or one that is not id-shaped, stamps
    // nothing rather than the word after the colon.
    expect(signInMethodOfPath('/callback/:id')).toBe(null);
    expect(signInMethodOfPath('/callback/:id', { id: '../elsewhere' })).toBe(null);
    expect(signInMethodOfPath('/callback/:id', { id: 'password' })).toBe(null);
    // Every upstream at once: catalogue providers and `genericOAuth` ones share this route.
    expect(signInMethodOfPath('/callback/microsoft')).toBe('microsoft');
    expect(signInMethodOfPath('/callback/keycloak-eu')).toBe('keycloak-eu');
    expect(signInMethodOfPath('/oauth2/callback/okta')).toBe('okta');
    expect(signInMethodOfPath('/bankid/collect')).toBe('bankid');
    expect(signInMethodOfPath('/supabase/session')).toBe('supabase');
    // Not a sign-in, and — the one that matters — an administrator's impersonation. Unknown
    // stamps null, and a null is refused by every policy rather than admitted by default.
    expect(signInMethodOfPath('/bankid/start')).toBe(null);
    expect(signInMethodOfPath('/admin/impersonate-user')).toBe(null);
    expect(signInMethodOfPath(undefined)).toBe(null);
  });

  it('refuses to read a stamp the callback path is not entitled to', () => {
    // `admin-api.ts` will not register an upstream under either of these ids, but a row
    // written before that check existed still can be — and reading its callback back as
    // `password` would hand a whole upstream directory to a password-only client. So the
    // read is fail-closed too: an unstamped session, refused under every policy.
    expect(signInMethodOfPath('/callback/password')).toBe(null);
    expect(signInMethodOfPath('/oauth2/callback/password')).toBe(null);
    expect(signInMethodOfPath('/callback/bankid')).toBe(null);
    // `supabase` is not in that list on purpose: `/supabase/session` stamps the id of a real
    // catalogue provider because those sessions ARE that upstream's.
    expect(signInMethodOfPath('/callback/supabase')).toBe('supabase');
  });
});

describe('a restricted client refuses a session established another way', () => {
  it('sends it back to sign in, while an unrestricted client is handed straight on', async () => {
    const cookie = await signInAs(ADMIN);
    const open = await register('Open RP', cookie);
    const microsoftOnly = await register('Directory RP', cookie, {
      signIn: { providers: ['microsoft'], password: false },
    });

    // The control, and it is the whole point of having one: this session, this issuer, this
    // moment — the only difference is the client's policy.
    expect(landedOn(await authorize(open, cookie))).toBe('/consent');
    expect(landedOn(await authorize(microsoftOnly, cookie))).toBe('/login');
  });

  it('checks the RESUME too — the path a filtered login screen cannot cover', async () => {
    const cookie = await signInAs(ADMIN);
    const microsoftOnly = await register('Directory RP', cookie, {
      signIn: { providers: ['microsoft'], password: false },
    });
    const parked = await authorize(microsoftOnly, cookie);
    const oauthQuery = (parked.headers.get('location') ?? '').split('?')[1] ?? '';
    expect(oauthQuery).toContain('sig=');

    // Sign in with a password, handing the pending request back exactly as the SPA does. The
    // screen would never have offered this button — but `POST /sign-in/email` does not need a
    // screen, which is why the drawing is not the policy.
    const signIn = await call('/api/auth/sign-in/email', {
      method: 'POST',
      headers: FROM_FETCH,
      body: JSON.stringify({ ...ADMIN, oauth_query: oauthQuery }),
    });
    expect(signIn.status).toBe(200);
    const body = (await signIn.json()) as { redirect?: boolean; url?: string };
    // A session was made — that part is not refused, and must not be: this person may well
    // sign into the console. What they do not get is a code for THIS client.
    expect(body.url?.startsWith('/consent')).toBe(false);
    expect(body.url?.startsWith('/login')).toBe(true);
  });

  it('admits the session once it was established a way the client accepts', async () => {
    const cookie = await signInAs(ADMIN);
    const passwordOnly = await register('Password RP', cookie, {
      signIn: { providers: [], password: true },
    });
    expect(landedOn(await authorize(passwordOnly, cookie))).toBe('/consent');
  });

  it('answers a silent (`prompt=none`) request with login_required, not a code', async () => {
    const cookie = await signInAs(ADMIN);
    const microsoftOnly = await register('Silent RP', cookie, {
      signIn: { providers: ['microsoft'], password: false },
    });
    const res = await authorize(microsoftOnly, cookie, { prompt: 'none' });

    // The relying party asked not to interact, so it gets the spec's answer at its own
    // callback rather than a login page in a hidden frame it cannot show.
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(RP_REDIRECT);
    expect(location.searchParams.get('error')).toBe('login_required');
    expect(location.searchParams.get('code')).toBe(null);
  });

  it('refuses a session that predates the stamp', async () => {
    const cookie = await signInAs(ADMIN);
    const microsoftOnly = await register('Directory RP', cookie, {
      signIn: { providers: ['microsoft'], password: false },
    });
    // What an install upgraded into this feature actually holds: live sessions with no
    // recorded method. Fail-closed costs those people one sign-in; admitting them would make
    // the restriction advisory for as long as the longest session lives.
    db.prepare('UPDATE session SET sign_in_provider = NULL').run();
    expect(landedOn(await authorize(microsoftOnly, cookie))).toBe('/login');
  });

  it('lets a password session through a client with no policy at all', async () => {
    const cookie = await signInAs(ADMIN);
    const unpoliced = await register('Plain RP', cookie, { plan: 'internal' });
    db.prepare('UPDATE session SET sign_in_provider = NULL').run();
    // No policy, so nothing to fail closed about — an unstamped session is only a problem
    // for a client that asked for something specific.
    expect(landedOn(await authorize(unpoliced, cookie))).toBe('/consent');
  });
});

/**
 * THE ROUND TRIP THE POLICY EXISTS FOR — and the one this file used to skip.
 *
 * Every case above establishes its session with a password, because that is what a test can
 * do without an upstream, and each proves a REFUSAL. What none of them proved is the pass:
 * a person who signs in through the very provider the client names, and is let through. That
 * is not a symmetric restatement of the refusal, because the two read different halves of
 * the same mechanism — the refusal only needs the stamp to be absent, and an implementation
 * that stamped `null` on every provider sign-in satisfies all of it while the feature is
 * unusable. Which is precisely what shipped (#1381): the callback's route is the literal
 * `/callback/:id`, the stamp read the id out of the path, and so a client restricted to one
 * directory sent the person to that directory, refused the session it got back, and returned
 * them to a login screen whose only button starts the same trip — a loop with no way out but
 * the address bar.
 *
 * So this drives the real callback, and it asserts the two things a hand-written path cannot
 * reach: what the stamp actually says, and that the authorize the person came for completes.
 */
describe('a session established through the provider the client names', () => {
  const ACME_DISCOVERY = {
    issuer: 'https://id.acme.test',
    authorization_endpoint: 'https://id.acme.test/oauth/authorize',
    token_endpoint: 'https://id.acme.test/oauth/token',
    userinfo_endpoint: 'https://id.acme.test/oauth/userinfo',
    jwks_uri: 'https://id.acme.test/.well-known/jwks.json',
  };
  /** Somebody who has never been here before, arriving through the upstream. */
  const UPSTREAM_PROFILE = {
    sub: 'acme-subject-1',
    email: 'staff@acme.test',
    email_verified: true,
    name: 'Acme Staff',
  };

  const realFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const target = String(input instanceof Request ? input.url : input);
      if (target === `${ACME_DISCOVERY.issuer}/.well-known/openid-configuration`) return Response.json(ACME_DISCOVERY);
      if (target === ACME_DISCOVERY.token_endpoint) {
        return Response.json({ access_token: 'an-upstream-access-token', token_type: 'Bearer', expires_in: 3600 });
      }
      if (target === ACME_DISCOVERY.userinfo_endpoint) return Response.json(UPSTREAM_PROFILE);
      return realFetch(input as never, init);
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Save the upstream as the providers panel saves one, and rebuild the issuer over it. */
  function saveAcme(): void {
    db.prepare(
      `INSERT INTO identity_provider
         (provider_id, client_id, client_secret, tenant_id, issuer, label, endpoints, allow_signup, trust_email, disabled, updated_at)
       VALUES ('acme', 'acme-client-id', 'acme-secret', NULL, ?, 'Acme SSO', ?, 1, 1, 0, 1)`,
    ).run(ACME_DISCOVERY.issuer, JSON.stringify(ACME_DISCOVERY));
    auth = rebuild();
  }

  /** Start the redirect flow and come back through the REAL callback, carrying its state
   *  cookie — the only way to reach the hook that writes the stamp. */
  async function signInThroughAcme(): Promise<string> {
    const started = await call('/api/auth/sign-in/social', {
      method: 'POST',
      headers: FROM_FETCH,
      body: JSON.stringify({ provider: 'acme', callbackURL: '/' }),
    });
    expect(started.status).toBe(200);
    const { url } = (await started.json()) as { url: string };
    const state = new URL(url).searchParams.get('state');
    const back = await call(`/api/auth/callback/acme?code=an-authorization-code&state=${state}`, {
      headers: { cookie: cookiesFrom(started) },
    });
    expect(back.status).toBe(302);
    return cookiesFrom(back);
  }

  const stamps = (): (string | null)[] =>
    (db.prepare('SELECT sign_in_provider FROM session ORDER BY created_at').all() as {
      sign_in_provider: string | null;
    }[]).map((r) => r.sign_in_provider);

  it('stamps the provider it was actually made with', async () => {
    saveAcme();
    await signInThroughAcme();
    // The admin's sign-up session from `beforeEach`, then this one. `null` here is the bug:
    // it is what a policy naming `acme` refuses, having just sent the person to acme.
    expect(stamps()).toEqual(['password', 'acme']);
  });

  it('is handed straight on to consent, instead of back to the login screen it came from', async () => {
    const adminCookie = await signInAs(ADMIN);
    const acmeOnly = await register('Directory RP', adminCookie, {
      signIn: { providers: ['acme'], password: false },
    });
    saveAcme();

    const cookie = await signInThroughAcme();
    // The loop, if this regresses: `/login` — whose one button is the trip just taken.
    expect(landedOn(await authorize(acmeOnly, cookie))).toBe('/consent');
  });

  it('sends a signed-out visitor straight to the upstream, and resumes the request on the way back', async () => {
    const adminCookie = await signInAs(ADMIN);
    const acmeOnly = await register('Directory RP', adminCookie, {
      signIn: { providers: ['acme'], password: false },
    });
    saveAcme();

    // No login screen in between: the authorize answer IS the upstream redirect.
    const sent = await authorize(acmeOnly, '');
    expect(landedOn(sent)).toBe(ACME_DISCOVERY.authorization_endpoint);
    const state = new URL(sent.headers.get('location') ?? '').searchParams.get('state');
    const back = await call(`/api/auth/callback/acme?code=an-authorization-code&state=${state}`, {
      headers: { ...NAVIGATE, cookie: cookiesFrom(sent) },
    });
    // The pending request rode along as `oauth_query`, so the callback resumes it.
    expect(landedOn(back)).toBe('/consent');
  });

  /** A GitHub client of the issuer's own: no relay in between to add a prompt. */
  function saveGithub(): void {
    db.prepare(
      `INSERT INTO identity_provider (provider_id, client_id, client_secret, allow_signup, trust_email, disabled, updated_at)
       VALUES ('github', 'github-client-id', 'github-secret', 1, 1, 0, 1)`,
    ).run();
    auth = rebuild();
  }

  it.each([
    // What an ordinary sign-in sends. It must stay without a question.
    ['nothing', {}, null, null],
    ['select_account', { prompt: 'select_account' }, 'select_account', 'login'],
    ['login', { prompt: 'login' }, 'select_account', 'login'],
  ])('carries a prompt of %s to the only upstream', async (_name, asked: Record<string, string>, github, acme) => {
    const adminCookie = await signInAs(ADMIN);
    const githubOnly = await register('GitHub RP', adminCookie, { signIn: { providers: ['github'], password: false } });
    const acmeOnly = await register('Directory RP', adminCookie, { signIn: { providers: ['acme'], password: false } });
    saveGithub();
    saveAcme();
    const promptAt = async (clientId: string, upstream: string) => {
      const sent = await authorize(clientId, '', asked);
      expect(landedOn(sent)).toBe(upstream);
      return new URL(sent.headers.get('location') ?? '').searchParams.get('prompt');
    };
    expect(await promptAt(githubOnly, 'https://github.com/login/oauth/authorize')).toBe(github);
    expect(await promptAt(acmeOnly, ACME_DISCOVERY.authorization_endpoint)).toBe(acme);
  });

  it('carries it from the login screen button too', async () => {
    const adminCookie = await signInAs(ADMIN);
    const either = await register('Two ways RP', adminCookie, { signIn: { providers: ['acme', 'github'] } });
    saveGithub();
    saveAcme();
    const screen = await authorize(either, '', { prompt: 'select_account' });
    expect(landedOn(screen)).toBe('/login');
    const pressed = await call('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { ...FROM_FETCH, cookie: cookiesFrom(screen) },
      body: JSON.stringify({ provider: 'github', callbackURL: '/', oauth_query: (screen.headers.get('location') ?? '').split('?')[1] }),
    });
    expect(new URL(((await pressed.json()) as { url: string }).url).searchParams.get('prompt')).toBe('select_account');
  });

  it('resumes a prompted request after the callback, without asking again', async () => {
    const adminCookie = await signInAs(ADMIN);
    const acmeOnly = await register('Directory RP', adminCookie, { signIn: { providers: ['acme'], password: false } });
    saveAcme();
    const earlier = await signInThroughAcme();
    // Someone already signed in here who asks for another account is sent out, and comes back in.
    const sent = await authorize(acmeOnly, earlier, { prompt: 'select_account' });
    expect(landedOn(sent)).toBe(ACME_DISCOVERY.authorization_endpoint);
    const state = new URL(sent.headers.get('location') ?? '').searchParams.get('state');
    const back = await call(`/api/auth/callback/acme?code=an-authorization-code&state=${state}`, {
      headers: { ...NAVIGATE, cookie: [earlier, cookiesFrom(sent)].join('; ') },
    });
    expect(landedOn(back)).toBe('/consent');
  });

  it('starts nothing for a fetch that is not a navigation', async () => {
    const adminCookie = await signInAs(ADMIN);
    const acmeOnly = await register('Scanned RP', adminCookie, { signIn: { providers: ['acme'], password: false } });
    saveAcme();
    const before = db.prepare('SELECT count(*) AS n FROM verification').get() as { n: number };
    expect(landedOn(await authorize(acmeOnly, '', {}, {}))).toBe('/login');
    expect(db.prepare('SELECT count(*) AS n FROM verification').get()).toEqual(before);
  });

  it('falls back to the login screen when the upstream cannot be decided', async () => {
    const adminCookie = await signInAs(ADMIN);
    const acmeOnly = await register('Broken RP', adminCookie, { signIn: { providers: ['acme'], password: false } });
    saveAcme();
    auth = rebuild({ straightThroughFor: () => { throw new Error('policy read failed'); } });
    expect(landedOn(await authorize(acmeOnly, ''))).toBe('/login');
  });

  it('still refuses the same session at a client that names a DIFFERENT provider', async () => {
    const adminCookie = await signInAs(ADMIN);
    const microsoftOnly = await register('Other Directory RP', adminCookie, {
      signIn: { providers: ['microsoft'], password: false },
    });
    saveAcme();

    const cookie = await signInThroughAcme();
    // The stamp is a real id now, so this refusal is the policy doing its job rather than
    // the fail-closed answer an unstamped session gets — the distinction the pass above buys.
    expect(landedOn(await authorize(microsoftOnly, cookie))).toBe('/login');
  });

  it('keeps the logout confirmation page when the confirmation is refused', async () => {
    const page = new Response('<form data-oidc-logout-confirmation></form>', { headers: { 'content-type': 'text/html' } });
    const answer = await withoutLogoutConfirmation(
      async (request) => (new URL(request.url).pathname.endsWith('/confirm') ? (new Response(null, { status: 403 }) as never) : (page as never)),
      new Request('http://localhost/api/auth/oauth2/end-session?client_id=c') as never,
    );
    expect(answer).toBe(page);
  });
});

describe('what the login screen is told', () => {
  const OFFERED = [
    { id: 'microsoft', label: 'Microsoft' },
    { id: 'google', label: 'Google' },
  ];

  it('narrows to the client policy, and says the narrowing was deliberate', async () => {
    const cookie = await signInAs(ADMIN);
    const clientId = await register('Directory RP', cookie, {
      signIn: { providers: ['microsoft'], password: false },
    });
    expect(clientSignIn(sql, clientId, OFFERED)).toEqual({
      providers: [{ id: 'microsoft', label: 'Microsoft' }],
      password: false,
      restricted: true,
      straightThrough: 'microsoft',
    });
  });

  it('offers everything for an unknown, an unpoliced and a disabled client alike', async () => {
    const cookie = await signInAs(ADMIN);
    const unpoliced = await register('Plain RP', cookie);
    const disabledId = await register('Disabled RP', cookie, { signIn: { providers: ['microsoft'] } });
    const disable = await api.request(`http://localhost/clients/${disabledId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ disabled: true }),
    });
    expect(disable.status).toBe(200);

    const unrestricted = { providers: OFFERED, password: true, restricted: false };
    for (const id of ['no-such-client', unpoliced, disabledId, null]) {
      expect(clientSignIn(sql, id, OFFERED)).toEqual(unrestricted);
    }
  });

  it('does not invent a button for a provider the issuer no longer has', () => {
    // The operator deleted Microsoft after narrowing a client to it. An empty list and no
    // password is a client nobody can sign into — which the screen says, rather than falling
    // back to offering everything (the one behaviour that would turn this into an open door).
    expect(effectiveSignIn({ providers: ['microsoft'], password: false }, [{ id: 'google', label: 'Google' }])).toEqual({
      providers: [],
      password: false,
      restricted: true,
    });
  });
});

describe('a client that leaves nothing to choose', () => {
  const OFFERED = [
    { id: 'microsoft', label: 'Microsoft' },
    { id: 'google', label: 'Google' },
  ];

  it.each<[string, SignInPolicy | undefined, string | undefined]>([
    ['one provider and nothing else', { providers: ['microsoft'], password: false }, 'microsoft'],
    ['no policy at all', undefined, undefined],
    ['a password form beside it', { providers: ['microsoft'], password: true }, undefined],
    ['an identifier-first step', { providers: ['microsoft'], password: false, identifierFirst: true }, undefined],
    // The route can refuse the session the only provider makes, and back there is the same provider.
    ['a domain route', { providers: ['microsoft'], password: false, domainRoutes: [{ domains: ['acme.test'], provider: 'google' }] }, undefined],
    ['two providers', { providers: null, password: false }, undefined],
  ])('%s', (_case, policy, expected) => {
    expect(straightThroughProvider(effectiveSignIn(policy, OFFERED))).toBe(expected);
  });

  it('leaves BankID to the screen, which opens it from the same answer', () => {
    const signIn = effectiveSignIn({ providers: ['bankid'], password: false }, [{ id: 'bankid', label: 'BankID' }]);
    expect(signIn.straightThrough).toBe('bankid');
    expect(straightThroughProvider(signIn)).toBeUndefined();
  });
});

describe('reading an operator-written policy', () => {
  it('treats absence, junk and an empty object as no policy', () => {
    expect(sanitizeSignInPolicy(undefined)).toBeUndefined();
    expect(sanitizeSignInPolicy(null)).toBeUndefined();
    expect(sanitizeSignInPolicy('microsoft')).toBeUndefined();
    expect(sanitizeSignInPolicy(['microsoft'])).toBeUndefined();
    expect(sanitizeSignInPolicy({})).toBeUndefined();
    expect(sanitizeSignInPolicy({ typo: ['microsoft'] })).toBeUndefined();
  });

  it('reads a present-but-unreadable half as its DENY value, never as the default', () => {
    // The fail-open shape: a hand-written or corrupted row whose author plainly meant to deny
    // passwords. Reading the quoted `'false'` as the documented default would enable the one
    // method the policy exists to refuse — so a present key that does not parse denies.
    expect(sanitizeSignInPolicy({ providers: ['microsoft'], password: 'false' })).toEqual({
      providers: ['microsoft'],
      password: false,
    });
    // And the same the other way: `providers` present and unreadable is "no upstream", not
    // "any upstream". `[]` rather than `null` is exactly that difference.
    expect(sanitizeSignInPolicy({ providers: 'microsoft', password: true })).toEqual({
      providers: [],
      password: true,
    });
    expect(sanitizeSignInPolicy({ providers: ['MICROSOFT'] })).toEqual({ providers: [], password: true });
    // Absence is still the documented default — that is what keeps every existing client's
    // behaviour unchanged, and it is a different thing from a key that failed to parse.
    expect(sanitizeSignInPolicy({ providers: ['microsoft'] })).toEqual({
      providers: ['microsoft'],
      password: true,
    });
  });

  it('reads either half alone, and tells "any provider" from "no provider"', () => {
    expect(sanitizeSignInPolicy({ password: false })).toEqual({ providers: null, password: false });
    expect(sanitizeSignInPolicy({ providers: ['microsoft', 'microsoft'] })).toEqual({
      providers: ['microsoft'],
      password: true,
    });
    expect(sanitizeSignInPolicy({ providers: [] })).toEqual({ providers: [], password: true });
    // `null` is every provider the issuer offers; `[]` is none of them. `policyAdmits` is
    // where that distinction has to survive.
    expect(policyAdmits({ providers: null, password: false }, 'anything')).toBe(true);
    expect(policyAdmits({ providers: [], password: true }, 'anything')).toBe(false);
  });

  it('refuses an unstamped session under any policy, and admits it under none', () => {
    expect(policyAdmits(undefined, null)).toBe(true);
    expect(policyAdmits({ providers: null, password: true }, null)).toBe(false);
  });
});

describe('saving a policy', () => {
  it('refuses one that would lock everyone out', async () => {
    const cookie = await signInAs(ADMIN);
    const res = await api.request('http://localhost/clients', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        client_name: 'Impossible RP',
        redirect_uris: [RP_REDIRECT],
        application_type: 'native',
        metadata: { signIn: { providers: [], password: false } },
      }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('lock every user out');
  });

  it('refuses a misspelt key rather than storing a restriction that never applies', async () => {
    const cookie = await signInAs(ADMIN);
    const clientId = await register('Directory RP', cookie, { signIn: { providers: ['microsoft'] } });
    const res = await api.request(`http://localhost/clients/${clientId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ metadata: { signIn: { provider: ['microsoft'] } } }),
    });
    expect(res.status).toBe(400);
    // And the stored policy is untouched — a refused save must not half-apply.
    expect(readSignInPolicy(sql, clientId)).toEqual({ providers: ['microsoft'], password: true });
  });

  it('accepts each half on its own', () => {
    expect(assertSignInPolicy({ providers: ['microsoft'] })).toEqual({ providers: ['microsoft'], password: true });
    expect(assertSignInPolicy({ password: false })).toEqual({ providers: null, password: false });
    expect(() => assertSignInPolicy({ providers: ['Microsoft'] })).toThrow();
  });
});

describe('identifier-first: an email domain signs in ONE way', () => {
  const POLICY = assertSignInPolicy({
    providers: [],
    password: true,
    passwordSecondFactor: 'sms',
    identifierFirst: true,
    domainRoutes: [{ domains: ['acme.se', 'acme.com'], provider: 'microsoft' }],
  });
  const OFFERED = [{ id: 'microsoft', label: 'Microsoft' }];

  it('stores the routes, and writes a domain the way DNS spells it', () => {
    expect(POLICY.identifierFirst).toBe(true);
    expect(POLICY.domainRoutes).toHaveLength(1);
    expect(() => assertSignInPolicy({ domainRoutes: [{ domains: ['Acme.se'], provider: 'microsoft' }] })).toThrow();
  });

  it('refuses a policy it would silently not apply', () => {
    const route = (domains: string[], provider = 'microsoft') => ({ domainRoutes: [{ domains, provider }] });
    expect(() => assertSignInPolicy(route(['someone@acme.se']))).toThrow(/domain/);
    expect(() => assertSignInPolicy(route(['*.acme.se']))).toThrow(/domain/);
    expect(() => assertSignInPolicy(route([]))).toThrow();
    // `password` is a stamp, not an upstream; a route to it would lock a domain INTO passwords.
    expect(() => assertSignInPolicy(route(['acme.se'], 'password'))).toThrow();
    expect(() => assertSignInPolicy({ domainRoutes: [
      { domains: ['acme.se'], provider: 'microsoft' },
      { domains: ['acme.se'], provider: 'google' },
    ] })).toThrow(/routed twice/);
    // Routes alone are a way in (an admin app: Microsoft for one domain, nobody else).
    expect(() => assertSignInPolicy({ password: false, providers: [], ...route(['acme.se']) })).not.toThrow();
  });

  it('LOCKS a routed address to its provider, and keeps everyone else off it', () => {
    // A password session for the routed address is refused — which is what stops a staff
    // member registering a password under the work address to skip their directory.
    expect(policyAdmits(POLICY, 'microsoft', 'Anna@ACME.se')).toBe(true);
    expect(policyAdmits(POLICY, 'password-sms', 'anna@acme.se')).toBe(false);
    expect(policyAdmits(POLICY, 'password', 'anna@acme.se')).toBe(false);
    expect(policyAdmits(POLICY, 'bankid', 'anna@acme.com')).toBe(false);
    // Anyone else: the open methods only. Microsoft is a route, not an open provider; and a
    // bare password no longer passes once SMS is required.
    expect(policyAdmits(POLICY, 'password-sms', 'bo@example.org')).toBe(true);
    expect(policyAdmits(POLICY, 'password', 'bo@example.org')).toBe(false);
    expect(policyAdmits(POLICY, 'microsoft', 'bo@example.org')).toBe(false);
    // An address we cannot read cannot be shown to be outside every route.
    expect(policyAdmits(POLICY, 'password-sms', null)).toBe(false);
    // A subdomain is a different directory.
    expect(policyAdmits(POLICY, 'password-sms', 'bo@mail.acme.se')).toBe(true);
  });

  it('an unreadable stored route fails closed, never to "no lock"', () => {
    const broken = sanitizeSignInPolicy({ password: true, domainRoutes: 'acme.se' });
    expect(broken?.password).toBe(false);
    expect(broken?.providers).toEqual([]);
  });

  it('resolves the second step from the domain alone', () => {
    expect(resolveSignInRoute(POLICY, OFFERED, 'anna@acme.se')).toEqual({
      kind: 'provider', provider: { id: 'microsoft', label: 'Microsoft' },
    });
    expect(resolveSignInRoute(POLICY, OFFERED, 'bo@example.org')).toEqual({ kind: 'password', secondFactor: 'sms' });
    // The provider was removed from the issuer: not a fall-through to the password form.
    expect(resolveSignInRoute(POLICY, [], 'anna@acme.se')).toEqual({ kind: 'none' });
    const adminOnly = assertSignInPolicy({
      providers: [], password: false, identifierFirst: true,
      domainRoutes: [{ domains: ['acme.se'], provider: 'microsoft' }],
    });
    expect(resolveSignInRoute(adminOnly, OFFERED, 'bo@example.org')).toEqual({ kind: 'none' });
  });

  it('does not publish the routes on the public per-client read', () => {
    const shown = effectiveSignIn(POLICY, OFFERED);
    expect(shown.identifierFirst).toBe(true);
    expect(shown.providers).toEqual([]);
    expect(JSON.stringify(shown)).not.toContain('acme');
  });

  it("is ENFORCED at authorize, by the signed-in session's own address", async () => {
    const cookie = await signInAs(ADMIN); // admin@auth.test, signed in with a password
    const routedHere = await register('Admin app', cookie, {
      signIn: { providers: [], password: true, identifierFirst: true, domainRoutes: [{ domains: ['auth.test'], provider: 'microsoft' }] },
    });
    const routedElsewhere = await register('Public app', cookie, {
      signIn: { providers: [], password: true, identifierFirst: true, domainRoutes: [{ domains: ['acme.se'], provider: 'microsoft' }] },
    });
    // Same session, same issuer: only the client's routes differ.
    expect(landedOn(await authorize(routedHere, cookie))).toBe('/login');
    expect(landedOn(await authorize(routedElsewhere, cookie))).toBe('/consent');
  });
});
