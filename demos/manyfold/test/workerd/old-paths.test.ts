/**
 * The old operation paths (`src/old-paths.ts`) on the DEPLOYED worker: behind the same sign-in,
 * run through the same operation and its permission check, with the input parsed by the same
 * schema as on the REST route.
 */
import { SELF, env } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

const ORIGIN = 'https://manyfold.test';
const owner = principalId.parse(ulid());
const tenant = tenantId.parse(ulid());
const scope = scopeId.parse(ulid());
const entitlements = (JSON.parse(env.TEST_INSTALL_ENTITLEMENTS) as string[]).map((entitlementKey) => ({
  entitlementKey,
  expiresAt: null,
  quota: null,
  plan: null,
  grantedAt: null,
  grantedBy: null,
}));

/** A relying-party session cookie (`sb_session`, an HS256 JWT) for one login. */
async function session(sub: string): Promise<string> {
  const { sessionSecret } = await env.AUTH.get(env.AUTH.idFromName(tenant)).authWiring(scope);
  const b64 = (v: ArrayBuffer | string) =>
    btoa(typeof v === 'string' ? v : String.fromCharCode(...new Uint8Array(v)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64(JSON.stringify({ alg: 'HS256' }))}.${b64(
    JSON.stringify({ sub, email: `${sub}@acme.test`, name: sub, iat: now, exp: now + 3600 }),
  )}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(sessionSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `sb_session=${unsigned}.${b64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(unsigned)))}`;
}

async function call(path: string, sub: string | null, body?: unknown): Promise<Response> {
  return SELF.fetch(`${ORIGIN}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      origin: ORIGIN,
      'content-type': 'application/json',
      'x-substrat-tenant': tenant,
      'x-substrat-scope': scope,
      'x-substrat-router': env.ROUTER_SECRET,
      ...(sub === null ? {} : { cookie: await session(sub) }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const platform = (path: string, body: unknown) =>
  SELF.fetch(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  // The identity issuer answers nothing: the sign-in below needs nothing from it.
  vi.stubGlobal('fetch', async () => new Response('not found', { status: 404 }));
  const node = { tenantId: tenant, scopeId: scope };
  expect((await platform('/internal/provision', { ...node, owner, entitlements, slug: 'site-old-paths', name: 'Old paths' })).status).toBe(201);
  const value = JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.test', clientId: 'client', clientSecret: 'secret-1' });
  expect((await platform('/internal/configure', { ...node, entries: [{ key: 'substrat:auth', value }] })).status).toBe(200);
  expect((await call('/api/me', 'sub-ann')).status).toBe(200); // claims the owner seat
});
afterAll(() => vi.unstubAllGlobals());

describe('the old operation paths on the deployed worker', () => {
  it('runs the same operation: what the old path creates, both paths read back', async () => {
    const created = await call('/api/op/manyfold/create-entry', 'sub-ann', { typeKey: 'page', body: { title: 'From the old path' } });
    expect(created.status).toBe(200);
    const { id } = (await created.json()) as { id: string };

    const old = await call('/api/op/manyfold/list-entries', 'sub-ann', {});
    expect(await old.json()).toMatchObject({ entries: [{ id }], nextCursor: null });
    const rest = await call('/api/entries', 'sub-ann');
    expect(await rest.json()).toMatchObject([{ id }]);
  });

  it('refuses a caller who is not signed in, or holds nothing here', async () => {
    expect((await call('/api/op/manyfold/whoami', null, {})).status).toBe(401);
    expect((await call('/api/op/manyfold/whoami', 'sub-bob', {})).status).toBe(401);
  });

  it('parses the input with the operation\'s own schema', async () => {
    const res = await call('/api/op/manyfold/get-entry', 'sub-ann', {});
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'validation_failed' });
  });
});
