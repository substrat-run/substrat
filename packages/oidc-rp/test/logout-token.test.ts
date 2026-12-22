import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { LogoutTokenRefused, verifyLogoutToken, type OidcEnv } from '../src/index.js';

/**
 * The logout token an issuer posts when a session ends there (OIDC Back-Channel Logout 1.0 §2.6).
 * Each case has an issuer URL of its own: discovery and keys are cached per issuer.
 */

const EVENTS = { 'http://schemas.openid.net/event/backchannel-logout': {} };
const now = () => Math.floor(Date.now() / 1000);

let issuers = 0;
let ISSUER: string;
let env: OidcEnv;
let key: CryptoKey;
let strangerKey: CryptoKey;
let jwks: { keys: object[] };
/** The status the issuer's key endpoint answers with. */
let keysStatus: number;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey as CryptoKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), alg: 'RS256', kid: 'k1' }] };
  strangerKey = (await generateKeyPair('RS256')).privateKey as CryptoKey;
});

beforeEach(() => {
  ISSUER = `https://logout-issuer-${++issuers}.test`;
  env = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: 'client-1', OIDC_CLIENT_SECRET: 's', SESSION_SECRET: 'session-secret-000000000000000000000001' };
  keysStatus = 200;
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` });
    }
    if (url === `${ISSUER}/jwks`) return keysStatus === 200 ? Response.json(jwks) : new Response('', { status: keysStatus });
    throw new Error(`unexpected fetch in test: ${url}`);
  }) as typeof fetch);
});

afterEach(() => vi.unstubAllGlobals());

/** A valid token with `claims` laid over it; a claim set to `undefined` is left out. */
const token = (claims: Record<string, unknown> = {}, { typ = 'logout+jwt' as string | undefined, by = key } = {}) =>
  new SignJWT({ iss: ISSUER, aud: 'client-1', iat: now(), exp: now() + 120, jti: 'j-1', sub: 'u-1', sid: 's-1', events: EVENTS, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1', ...(typ ? { typ } : {}) })
    .sign(by);

describe('verifyLogoutToken', () => {
  it('names the session and the person, and when the issuer said so', async () => {
    const iat = now() - 30;
    expect(await verifyLogoutToken(env, await token({ iat }))).toEqual({ issuer: ISSUER, sub: 'u-1', sid: 's-1', issuedAt: new Date(iat * 1000).toISOString() });
  });

  it('takes either one alone', async () => {
    expect(await verifyLogoutToken(env, await token({ sid: undefined }))).not.toHaveProperty('sid');
    expect(await verifyLogoutToken(env, await token({ sub: undefined }))).not.toHaveProperty('sub');
  });

  it.each([undefined, 'JWT', 'application/logout+jwt'])('accepts typ %s, which issuers send too', async (typ) => {
    expect((await verifyLogoutToken(env, await token({}, { typ }))).sid).toBe('s-1');
  });

  it('dates a token from an issuer whose clock runs ahead no later than now', async () => {
    const { issuedAt } = await verifyLogoutToken(env, await token({ iat: now() + 30 }));
    expect(Date.parse(issuedAt)).toBeLessThanOrEqual(Date.now());
  });

  it.each<[string, () => Promise<string>]>([
    ['another key', () => token({}, { by: strangerKey })],
    ['another issuer', () => token({ iss: 'https://elsewhere.test' })],
    ['another client', () => token({ aud: 'client-2' })],
    ['expired', () => token({ iat: now() - 600, exp: now() - 480 })],
    ['no exp', () => token({ exp: undefined })],
    ['no iat', () => token({ iat: undefined })],
    ['issued in the future', () => token({ iat: now() + 600, exp: now() + 720 })],
    ['neither sid nor sub', () => token({ sid: undefined, sub: undefined })],
    ['a sid that is not a string', () => token({ sid: 7 })],
    ['an empty sub', () => token({ sub: '' })],
    ['a nonce, as an ID token has', () => token({ nonce: 'n-1' })],
    ['no events', () => token({ events: undefined })],
    ['another event', () => token({ events: { 'https://example.test/other': {} } })],
    ['an event that is not an object', () => token({ events: { 'http://schemas.openid.net/event/backchannel-logout': true } })],
    ['the type of an access token', () => token({}, { typ: 'at+jwt' })],
    ['no token at all', async () => 'not-a-token'],
    [
      'the client secret as its key',
      () => new SignJWT({ iss: ISSUER, aud: 'client-1', sub: 'u-1', iat: now(), exp: now() + 120, events: EVENTS }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('s')),
    ],
    [
      'no signature',
      async () => {
        const [, payload] = (await token()).split('.');
        return `${btoa('{"alg":"none"}').replace(/=+$/, '')}.${payload}.`;
      },
    ],
  ])('refuses one with %s', async (_name, make) => {
    await expect(verifyLogoutToken(env, await make())).rejects.toBeInstanceOf(LogoutTokenRefused);
  });

  it('does not call the token refused when the issuer\'s keys cannot be read', async () => {
    keysStatus = 503;
    const failure = await verifyLogoutToken(env, await token()).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(LogoutTokenRefused);
  });
});
