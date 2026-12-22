/**
 * The issuer's logout (OIDC Back-Channel Logout 1.0) through the door, with the real provider: the
 * address is served, and whether the request's session has ended is asked in the one call to the
 * identity directory a request makes for its wiring.
 */
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));
const { workerDoor } = await import('../src/worker-door.js');

const ISSUER = 'https://issuer.example.test';
const SECRET = 'session-secret-000000000000000000000001';
const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const utf8 = (s: string) => new TextEncoder().encode(s);
/** The session cookie a sign-in from the issuer's session `isid` leaves. */
async function cookieFrom(isid: string): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const body = `${b64url(utf8('{"alg":"HS256"}'))}.${b64url(utf8(JSON.stringify({ sub: 'ann', iat, exp: iat + 3600, isid })))}`;
  const key = await crypto.subtle.importKey('raw', utf8(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `sb_session=${body}.${b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(body))))}`;
}

function served() {
  const directory = {
    authWiring: vi.fn(async (_scope: string, session?: { issuerSid?: string }) => ({
      config: { 'substrat:auth': JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'app' }) },
      sessionSecret: SECRET,
      endedBy: session?.issuerSid === 'ended' ? [ISSUER] : [],
    })),
    recordLogout: vi.fn(async () => {}),
    sessionEndedBy: vi.fn(async () => []),
    resolvePrincipal: async () => principalId.parse(ulid()),
  };
  const door = workerDoor<object>({
    directory: () => directory as never,
    nodeFor: () => node,
    hostFor: () => ({ getScope: async () => ({}), grantSelfShapesLocal: async () => [] }) as never,
    envSpec: [],
  });
  const app = new Hono<{ Bindings: object }>();
  door.mount(app);
  app.get('/', async (c) => {
    await door.scope(c);
    return c.text('in');
  });
  return { app, directory };
}

it.each([['standing', 200], ['ended', 401]])('a request on a session that is %s is answered %i, for one call', async (isid, status) => {
  const { app, directory } = served();
  expect((await app.request('/', { headers: { cookie: await cookieFrom(isid) } }, {})).status).toBe(status);
  expect(directory.authWiring).toHaveBeenCalledOnce();
  expect(directory.sessionEndedBy).not.toHaveBeenCalled();
});

it('serves the address the issuer posts to', async () => {
  const { app, directory } = served();
  const res = await app.request('/api/auth/backchannel-logout', { method: 'POST', body: new URLSearchParams({ other: 'field' }) }, {});
  expect([res.status, res.headers.get('cache-control')]).toEqual([400, 'no-store']);
  expect(directory.recordLogout).not.toHaveBeenCalled();
});
