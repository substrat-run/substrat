/**
 * Open sign-up through the generated entry (#3378): the storefront's self-service shopper, which
 * the node server did by hand and the entry now declares (`substrat.entry.signUp`). Driven as the
 * router and the platform drive it (assertion headers, `/internal/*` with the platform secret, a
 * session cookie signed with the tenant's own secret):
 *
 *   - a stranger whose issuer verified their address is let in as a shopper, with a customer record
 *     of their own (`shop/sign-up`, run by the door as them) that they can check out on and read the
 *     orders of;
 *   - a second newcomer gets a record of their own, and cannot bill or read the first one's;
 *   - a stranger with no verified address is let in as nobody: `/api/me` is 401, and the
 *     storefront serves them as its anonymous visitor;
 *   - an install that sets its `SIGN_UP` setting to `closed` lets no newcomer in, and lets them in
 *     again once it is `open`.
 */
import { SELF, env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

/** The relying-party session cookie (`@substrat-run/oidc-rp`'s name), and a mint for it: an HS256 JWT. */
const SESSION_COOKIE = 'sb_session';
async function mintSession(secret: string, user: { id: string; email: string; verified: boolean }): Promise<string> {
  const b64 = (v: ArrayBuffer | string) =>
    btoa(typeof v === 'string' ? v : String.fromCharCode(...new Uint8Array(v)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: user.id, email: user.email, email_verified: user.verified, name: user.id, iat: now, exp: now + 3600 };
  const unsigned = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(JSON.stringify(claims))}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${unsigned}.${b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)))}`;
}

const owner = principalId.parse(ulid());
const i: { t: TenantId; s: ScopeId } = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };

const platform = (path: string, body: unknown) =>
  SELF.fetch(`https://shop.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

/** A request routed to the storefront, as the login `sub` (verified address unless said otherwise), or as nobody. */
async function as(
  sub: string | null,
  path: string,
  body?: unknown,
  opts: { verified?: boolean } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-substrat-tenant': i.t,
    'x-substrat-scope': i.s,
    'x-substrat-router': env.ROUTER_SECRET,
  };
  if (sub !== null) {
    const { sessionSecret } = await env.AUTH.get(env.AUTH.idFromName(i.t)).authWiring(i.s);
    headers.cookie = `${SESSION_COOKIE}=${await mintSession(sessionSecret, { id: sub, email: `${sub}@kund.test`, verified: opts.verified ?? true })}`;
  }
  return SELF.fetch(`https://shop.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** The answer as JSON, failing with its body when the status is not `status`. */
async function expectJson<T>(res: Response | Promise<Response>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, await r.clone().text()).toBe(status);
  return (await r.json()) as T;
}

let variantId: string;

beforeAll(async () => {
  // The issuer keeps no places index: every request to it is answered 404, and none is needed here.
  vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
  expect((await platform('/internal/provision', { tenantId: i.t, scopeId: i.s, owner })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.test', clientId: `client-${i.s}`, clientSecret: 'secret-1' });
  expect((await platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries: [{ key: 'substrat:auth', value }] })).status).toBe(200);

  // The first sign-in takes the open owner seat, as on any new install, and stocks one coffee.
  expect(await expectJson(as('sub-astrid', '/api/me'))).toMatchObject({ principal: owner, role: 'shop-admin' });
  const product = await expectJson<{ id: string }>(
    as('sub-astrid', '/api/products', { slug: 'chelbesa', name: 'Chelbesa', origin: 'Etiopien', notes: 'Jasmin.' }),
  );
  const variant = await expectJson<{ id: string }>(
    as('sub-astrid', `/api/products/${product.id}/variants`, { sku: 'CHEL-250', grind: 'Hela bönor', sizeLabel: '250 g', priceAmount: '165' }),
  );
  variantId = variant.id;
  await expectJson(as('sub-astrid', `/api/variants/${variantId}/stock`, { onHand: 10 }));
  await expectJson(as('sub-astrid', `/api/products/${product.id}/publish`, {}));
});
afterEach(() => vi.unstubAllGlobals());

/** A cart with one bag in it, opened by `sub`. */
async function cartOf(sub: string): Promise<string> {
  const cart = await expectJson<{ id: string }>(as(sub, '/api/carts', {}));
  await expectJson(as(sub, `/api/carts/${cart.id}/lines`, { variantId, qty: 1 }));
  return cart.id;
}

describe('the storefront lets a stranger sign up as a shopper (#3378)', () => {
  it('admits a verified newcomer as a shopper with a record of their own, keeps the next one out of it, and admits nobody unverified', async () => {
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));

    // A newcomer: a shopper on a customer record of their own, the same one on every request.
    const ny = await expectJson<{ principal: string; role: string; customerId: string | null }>(as('sub-nykund', '/api/me'));
    expect(ny).toMatchObject({ role: 'customer' });
    expect(ny.customerId).not.toBeNull();
    expect(ny.principal).not.toBe(owner);
    expect(await expectJson(as('sub-nykund', '/api/me'))).toMatchObject({ principal: ny.principal, customerId: ny.customerId });

    // They check out on it and read their order back.
    const { order } = await expectJson<{ order: { id: string } }>(as('sub-nykund', `/api/carts/${await cartOf('sub-nykund')}/checkout`, { customerId: ny.customerId }));
    const mine = await expectJson<{ id: string }[]>(as('sub-nykund', '/api/portal/orders'));
    expect(mine.map((o) => o.id)).toEqual([order.id]);

    // A second newcomer gets a record of their own, and can neither read nor bill the first one's.
    const next = await expectJson<{ principal: string; customerId: string | null }>(as('sub-nasta', '/api/me'));
    expect(next.customerId).not.toBeNull();
    expect(next.customerId).not.toBe(ny.customerId);
    expect(await expectJson<unknown[]>(as('sub-nasta', '/api/portal/orders'))).toEqual([]);
    const billed = await as('sub-nasta', `/api/carts/${await cartOf('sub-nasta')}/checkout`, { customerId: ny.customerId });
    expect(billed.status, await billed.clone().text()).toBe(403);

    // Somebody whose issuer verified no address is let in as nobody, and browses as the visitor.
    expect((await as('sub-okand', '/api/me', undefined, { verified: false })).status).toBe(401);
    expect((await as('sub-okand', '/api/catalog', undefined, { verified: false })).status).toBe(200);
    expect((await as('sub-okand', '/api/carts', {}, { verified: false })).status).toBe(403);
  });
});

describe('an install closes its own sign-up (#3378)', () => {
  it('admits no newcomer while its SIGN_UP setting is closed, and admits them once it is open again', async () => {
    vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
    const signUp = (value: string) => platform('/internal/configure', { tenantId: i.t, scopeId: i.s, entries: [{ key: 'SIGN_UP', value }] });

    expect((await signUp('closed')).status).toBe(200);
    expect((await as('sub-stangd', '/api/me')).status).toBe(401);
    // The owner is still the owner, and the storefront still serves the visitor.
    expect(await expectJson(as('sub-astrid', '/api/me'))).toMatchObject({ principal: owner });
    expect((await as(null, '/api/catalog')).status).toBe(200);

    expect((await signUp('open')).status).toBe(200);
    expect(await expectJson(as('sub-stangd', '/api/me'))).toMatchObject({ role: 'customer' });
  });
});
