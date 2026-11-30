/**
 * Sign-in through the generated entry (#3524): what moved from meridian's hand-written worker to
 * `workerDoor` and the declared routes, driven as the router does (assertion headers, a session
 * cookie signed with the tenant's own secret, so a session minted before the move is accepted).
 *
 *   - `/api/me` still carries the role, country and employee the SPA centres on;
 *   - an invite link is created by the admin, accepted by another login at the same paths an
 *     existing install's links point at, and refused to a non-admin;
 *   - an employee record created with a login attached gives that login its own-record shape at
 *     once, through `/api/invoke`, so they can read their own balance.
 */
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

/** The relying-party session cookie (`@substrat-run/oidc-rp`'s name), and a mint for it: an HS256 JWT. */
const SESSION_COOKIE = 'sb_session';
async function mintSession(secret: string, user: { id: string; email: string; name: string }): Promise<string> {
  const b64 = (v: ArrayBuffer | string) =>
    btoa(typeof v === 'string' ? v : String.fromCharCode(...new Uint8Array(v)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(
    JSON.stringify({ sub: user.id, email: user.email, name: user.name, iat: now, exp: now + 3600 }),
  )}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${unsigned}.${b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)))}`;
}

const owner = principalId.parse(ulid());
const entitlements = (JSON.parse(env.TEST_INSTALL_ENTITLEMENTS) as string[]).map((entitlementKey) => ({
  entitlementKey,
  expiresAt: null,
  quota: null,
  plan: null,
  grantedAt: null,
  grantedBy: null,
}));

const platform = (path: string, body: unknown) =>
  SELF.fetch(`https://meridian.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

const i: { t: TenantId; s: ScopeId } = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };

/** A request routed to the install, as the login `sub`. */
async function as(sub: string, path: string, body?: unknown): Promise<Response> {
  const { sessionSecret } = await env.AUTH.get(env.AUTH.idFromName(i.t)).authWiring(i.s);
  const session = await mintSession(sessionSecret, { id: sub, email: `${sub}@acme.test`, name: sub });
  return SELF.fetch(`https://meridian.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      cookie: `${SESSION_COOKIE}=${session}`,
      'content-type': 'application/json',
      'x-substrat-tenant': i.t,
      'x-substrat-scope': i.s,
      'x-substrat-router': env.ROUTER_SECRET,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeAll(async () => {
  // The issuer keeps no places index: every request to it is answered 404, and none is needed here.
  vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
  expect((await platform('/internal/provision', { tenantId: i.t, scopeId: i.s, owner, entitlements })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.test', clientId: `client-${i.s}`, clientSecret: 'secret-1' });
  expect((await platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries: [{ key: 'substrat:auth', value }] })).status).toBe(200);
});
afterEach(() => vi.unstubAllGlobals());

describe('meridian signs people in through the generated entry (#3524)', () => {
  it('owner, invite link, employee grant: the paths and answers the SPA reads', async () => {
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));

    // The first sign-in takes the owner seat, and `/api/me` says what the SPA routes on.
    const ownerMe = await as('sub-owner', '/api/me');
    expect(ownerMe.status, await ownerMe.clone().text()).toBe(200);
    expect(await ownerMe.json()).toMatchObject({ principal: owner, role: 'hr-admin', country: 'SE', employeeId: null });

    // The admin hands a teammate a link; the teammate accepts it while signed in.
    const created = await as('sub-owner', '/api/invites', { roleKey: 'payroll' });
    expect(created.status, await created.clone().text()).toBe(201);
    const invite = (await created.json()) as { principal: string; acceptUrl: string };
    const token = new URL(invite.acceptUrl).searchParams.get('invite')!;
    expect((await as('sub-mate', '/api/accept-invite', { token })).status).toBe(200);
    const mateMe = await as('sub-mate', '/api/me');
    expect(await mateMe.json()).toMatchObject({ principal: invite.principal, role: 'none', employeeId: null });

    // Managing invites is the admin's alone.
    expect((await as('sub-mate', '/api/invites')).status).toBe(403);

    // A record created with the teammate's login gives them their own-record shape at once.
    const employee = await as('sub-owner', '/api/invoke', {
      op: 'hr/create-employee',
      input: { number: 'E-1', name: 'Mate', principalRef: invite.principal },
    });
    expect(employee.status, await employee.clone().text()).toBe(200);
    const { id } = (await employee.json()) as { id: string };
    const balance = await as('sub-mate', '/api/invoke', { op: 'hr/balance', input: { employeeId: id } });
    expect(balance.status, await balance.clone().text()).toBe(200);
    expect(await (await as('sub-mate', '/api/me')).json()).toMatchObject({ role: 'employee', employeeId: id });
  });
});
