import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { LogoutToken } from '@substrat-run/oidc-rp';
import { BACKCHANNEL_LOGOUT_PATH, receiveBackchannelLogout, sessionHasEnded, type LogoutIssuer } from '../src/backchannel-logout.js';

/** What several issuers add; one issuer's answers are held through the provider (`oidc-rp-logout.test.ts`). */

const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'k1' };

let round = 0;
let first: LogoutIssuer;
let second: LogoutIssuer;
/** The issuers whose keys cannot be read. */
let down: string[];

beforeEach(() => {
  round += 1; // Discovery is cached per issuer for the life of the isolate.
  first = { OIDC_ISSUER: `https://first-${round}.test`, OIDC_CLIENT_ID: 'app' };
  second = { OIDC_ISSUER: `https://second-${round}.test`, OIDC_CLIENT_ID: 'app-2' };
  down = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const { origin, pathname } = new URL(String(input instanceof Request ? input.url : input));
    if (down.includes(origin)) return new Response('', { status: 503 });
    if (pathname === '/jwks') return Response.json({ keys: [jwk] });
    return Response.json({ issuer: origin, authorization_endpoint: `${origin}/a`, token_endpoint: `${origin}/t`, jwks_uri: `${origin}/jwks` });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function post(from: LogoutIssuer, issuers: LogoutIssuer[]) {
  const token = await new SignJWT({ sid: 's-1', events: { 'http://schemas.openid.net/event/backchannel-logout': {} } })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1', typ: 'logout+jwt' })
    .setIssuer(from.OIDC_ISSUER)
    .setAudience(from.OIDC_CLIENT_ID)
    .setJti('j-1')
    .setIssuedAt()
    .setExpirationTime('2m')
    .sign(privateKey);
  const recorded: LogoutToken[] = [];
  const request = new Request(`https://app.test${BACKCHANNEL_LOGOUT_PATH}`, { method: 'POST', body: new URLSearchParams({ logout_token: token }) });
  const response = await receiveBackchannelLogout(request, issuers, { record: async (logout) => void recorded.push(logout) });
  return { status: response.status, recorded: recorded.map((r) => r.issuer) };
}

it('records a token any one of the issuers vouches for, also while another cannot be asked', async () => {
  expect(await post(second, [first, second])).toEqual({ status: 200, recorded: [second.OIDC_ISSUER] });
  down = [first.OIDC_ISSUER];
  expect(await post(second, [first, second])).toEqual({ status: 200, recorded: [second.OIDC_ISSUER] });
});

it('refuses for good a token no issuer vouches for', async () => {
  const stranger = { OIDC_ISSUER: 'https://stranger.test', OIDC_CLIENT_ID: 'app' };
  expect(await post(stranger, [first, second])).toEqual({ status: 400, recorded: [] });
});

it('asks for the token again when an issuer that could vouch for it cannot be asked', async () => {
  down = [second.OIDC_ISSUER];
  expect(await post(second, [first, second])).toEqual({ status: 503, recorded: [] });
});

it('counts the word of the app\'s own issuers alone', async () => {
  const session = { sub: 'ann', issuedAt: '2026-12-01T00:00:10.000Z' };
  const by = (issuer: string) => ({ endedBy: async () => [issuer] });
  expect(await sessionHasEnded(by('https://b.test'), session, ['https://a.test', 'https://b.test'])).toBe(true);
  expect(await sessionHasEnded(by('https://c.test'), session, ['https://a.test', 'https://b.test'])).toBe(false);
});
