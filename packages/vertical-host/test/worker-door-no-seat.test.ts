/**
 * A person the issuer signs in who holds no seat here, through the door with the real provider.
 *
 * The case every new install met: the dashboard reserves the owner seat for the installer's
 * dashboard address (#3723), the app signs people in at the team's own issuer, and there the same
 * person often has another address. The sign-in binds nobody, `/api/me` answers `needs-setup` as
 * it does to a visitor who never signed in, and a page offers "sign in" again — which the issuer's
 * own session answers by signing them straight back in. The host now ends such a sign-in on a page
 * of its own, so no app page has to know.
 */
import { Hono } from 'hono';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
const { workerDoor } = await import('../src/worker-door.js');

const ISSUER = 'https://issuer.example.test';
const SECRET = 'session-secret-000000000000000000000001';
const RESERVED = 'installer@dashboard.example';
const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const owner = principalId.parse(ulid());

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = (s: string) => new TextEncoder().encode(s);

let signingKey: CryptoKey;
let jwk: JsonWebKey;
/** The claims the stub issuer's token endpoint signs next. */
let claims: Record<string, unknown> = {};

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  signingKey = pair.privateKey;
  jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
    }
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [{ ...jwk, alg: 'RS256', kid: 'k1', use: 'sig' }] });
    if (url === `${ISSUER}/token`) {
      const now = Math.floor(Date.now() / 1000);
      const body = `${b64url(utf8(JSON.stringify({ alg: 'RS256', kid: 'k1' })))}.${b64url(
        utf8(JSON.stringify({ iss: ISSUER, aud: 'app', iat: now, exp: now + 300, ...claims })),
      )}`;
      const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, utf8(body)));
      return Response.json({ id_token: `${body}.${b64url(sig)}`, access_token: 'at', token_type: 'Bearer' });
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  }) as typeof fetch);
});

/**
 * The tenant's directory, holding one owner seat reserved for `RESERVED` with no first-sign-in
 * window open — what an install from the dashboard leaves (#3723). The address rule is
 * `claimOwnerByAddress`'s: a verified match claims the seat, anything else claims nothing
 * (`owner-seat.test.ts` holds it over SQLite).
 */
function directoryOf() {
  const bound = new Map<string, string>();
  return {
    authWiring: async () => ({
      config: { 'substrat:auth': JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'app' }) },
      sessionSecret: SECRET,
    }),
    resolvePrincipal: async (_scope: string, sub: string) => bound.get(sub) ?? null,
    claimOwnerByAddress: async (_scope: string, sub: string, email: string | null) => {
      if (email?.toLowerCase() !== RESERVED || [...bound.values()].includes(owner)) return null;
      bound.set(sub, owner);
      return owner;
    },
    openInviteFor: async () => null,
    ownerSeat: async () =>
      [...bound.values()].includes(owner)
        ? { state: 'claimed' as const, owner, firstSignIn: null, claimLink: null }
        : { state: 'unclaimed' as const, owner, firstSignIn: { open: false, until: null }, claimLink: null, addressReserved: true as const },
  };
}

function served(opts: { unbound?: true; noAccessPage?: false } = {}) {
  const directory = directoryOf();
  const door = workerDoor<object>({
    directory: () => directory as never,
    nodeFor: () => node,
    hostFor: () => ({ getScope: async () => ({}), grantSelfShapesLocal: async () => [] }) as never,
    envSpec: [],
    ...opts,
  });
  const app = new Hono<{ Bindings: object }>();
  door.mount(app);
  return app;
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as never;
const setCookies = (res: Response): string[] => (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
/** The `cookie` header a browser sends after `res`: every cookie it set and did not clear. */
const jar = (res: Response): string =>
  setCookies(res)
    .map((c) => c.split(';')[0]!)
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

/** One sign-in round-trip, from the app's login route to its callback, as `who`. */
async function signIn(app: Hono<{ Bindings: object }>, who: Record<string, unknown>, returnTo = '/board'): Promise<Response> {
  const login = await app.request(`https://app.example.test/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`, {}, {}, ctx);
  const authorize = new URL(login.headers.get('location')!);
  claims = { ...who, nonce: authorize.searchParams.get('nonce') };
  return app.request(
    `https://app.example.test/api/auth/callback?code=c0de&state=${authorize.searchParams.get('state')}`,
    { headers: { cookie: jar(login) } },
    {},
    ctx,
  );
}

const elsewhere = { sub: 'team-ann', email: 'ann@team.example', email_verified: true, name: 'Ann Team' };

describe('a sign-in that binds nobody here', () => {
  it('ends on the host’s own page: who they are, that this account has no access, and what to do', async () => {
    const res = await signIn(served(), elsewhere);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const page = await res.text();
    expect(page).toContain('Ann Team');
    expect(page).toContain('ann@team.example');
    expect(page).toContain('reserved for the address this app was installed with');
    expect(page).not.toContain(RESERVED);
    expect(page).toContain('/api/auth/login?prompt=select_account&amp;returnTo=%2Fboard');
    expect(page).toContain('/api/auth/logout?federated&amp;returnTo=%2Fboard');
    // Still signed in, so "sign out" ends this session and the issuer's.
    expect(jar(res)).toContain('sb_session=');
  });

  it('a sign-in with the reserved address claims the seat and goes back to the page it began on', async () => {
    const res = await signIn(served(), { ...elsewhere, email: RESERVED });
    expect([res.status, res.headers.get('location')]).toEqual([302, '/board']);
  });

  // A claim or invite link is redeemed by the page after the sign-in, so nobody is bound yet at
  // the callback: the person must get back to that page, which is how an installer with another
  // address claims the seat at all.
  it.each(['/?claim=s3cret', '/?invite=s3cret'])('a sign-in made to redeem a link (%s) returns to its page', async (returnTo) => {
    const res = await signIn(served(), elsewhere, returnTo);
    expect([res.status, res.headers.get('location')]).toEqual([302, returnTo]);
  });

  it('an app that handles it itself opts out, and the callback returns to its page', async () => {
    const res = await signIn(served({ noAccessPage: false }), elsewhere);
    expect([res.status, res.headers.get('location')]).toEqual([302, '/board']);
  });

  it.each([
    // Unchanged for an app that has not opted in: the same answer a signed-out visitor gets.
    ['without unbound', {}, { status: 'needs-setup', firstSignInOpen: false, ownerAddressReserved: true }],
    [
      'with unbound',
      { unbound: true as const },
      { status: 'no-access', principal: null, display: 'Ann Team', email: 'ann@team.example', ownerSeatUnclaimed: true, firstSignInOpen: false, ownerAddressReserved: true },
    ],
  ])('/api/me for that signed-in person, %s', async (_label, opts, answer) => {
    const app = served({ ...opts, noAccessPage: false });
    const res = await signIn(app, elsewhere);
    const me = await app.request('https://app.example.test/api/me', { headers: { cookie: jar(res) } }, {}, ctx);
    expect(await me.json()).toEqual(answer);
  });
});
