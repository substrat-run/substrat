import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, PLATFORM_DOOR, rateLimitOf, type Env } from '../src/routes.js';
import { b64url, b64urlDecode, sha256b64url, signJwt } from '../src/jwt.js';
import { namespaceOf, pkcs8Pem, testStore, type TestStore } from './support.js';

/**
 * The relay's whole job is to stand between a tenant issuer and an upstream while holding
 * a credential neither of them may have (#1544), so the suite drives the real flow end to
 * end — authorize, upstream callback, token, userinfo — over the real store and the real
 * signing, with only the upstream itself faked.
 *
 * The cases that matter most are the ones nobody sees when they work: a code redeemed
 * twice, a verifier that does not match its challenge, a client secret that is close but
 * wrong, a disabled install. Each of those is a sign-in that must NOT happen.
 */

const NOW = 1_770_000_000_000;

/** A JWT-shaped id_token. Only its payload is ever read: the relay is the audience of a
 *  token it asked for over TLS, so it decodes rather than re-verifies (see `unverifiedClaims`). */
function fakeIdToken(claims: Record<string, unknown>): string {
  const encoder = new TextEncoder();
  return [
    b64url(encoder.encode(JSON.stringify({ alg: 'RS256' }))),
    b64url(encoder.encode(JSON.stringify(claims))),
    'signature',
  ].join('.');
}

interface Upstream {
  calls: { url: string; body: URLSearchParams }[];
  fetch: typeof globalThis.fetch;
}

/** A stand-in for Google/GitHub/Apple, recording what the relay sent it. */
function upstream(
  handler: (url: string, body: URLSearchParams) => { status?: number; json: unknown },
): Upstream {
  const calls: { url: string; body: URLSearchParams }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    calls.push({ url, body });
    const { status = 200, json } = handler(url, body);
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

let store: TestStore;

const envWith = (over: Partial<Env> = {}): Env => ({
  RELAY: namespaceOf(store) as unknown as Env['RELAY'],
  GOOGLE_CLIENT_ID: 'platform-google-id',
  GOOGLE_CLIENT_SECRET: 'platform-google-secret',
  GITHUB_CLIENT_ID: 'platform-github-id',
  GITHUB_CLIENT_SECRET: 'platform-github-secret',
  ...over,
});

/** The environment as the platform's own door hands it on (`PlatformCalls`). */
const atTheDoor = () => envWith({ [PLATFORM_DOOR]: true });

async function registerInstall(redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-google') {
  return store.registerClient({ name: 'An install', redirectUris: [redirectUri] }, NOW);
}

/** The PKCE pair a tenant issuer would generate. */
async function pkce() {
  const verifier = 'a-verifier-that-is-long-enough-to-be-real';
  return { verifier, challenge: await sha256b64url(verifier) };
}

beforeEach(() => {
  store = testStore();
});

describe('discovery', () => {
  it('declares an issuer that matches the URL a tenant configured, per provider', async () => {
    const app = createApp({ now: () => NOW });
    const res = await app.request('https://id.substrat.net/google/.well-known/openid-configuration', {}, envWith());
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe('https://id.substrat.net/google');
    expect(doc.authorization_endpoint).toBe('https://id.substrat.net/google/authorize');
    expect(doc.jwks_uri).toBe('https://id.substrat.net/google/jwks.json');
    expect(doc.id_token_signing_alg_values_supported).toEqual(['ES256']);
    expect(doc.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('404s a provider this deployment holds no credential for, rather than advertising it', async () => {
    const app = createApp({ now: () => NOW });
    // Apple's credentials are absent from `envWith`, so its whole surface is absent too —
    // a tenant's save-time discovery fails in the form instead of at a first sign-in.
    const res = await app.request('https://id.substrat.net/apple/.well-known/openid-configuration', {}, envWith());
    expect(res.status).toBe(404);
  });

  it('404s a provider it has never heard of, as a problem document', async () => {
    const app = createApp({ now: () => NOW });
    const res = await app.request('https://id.substrat.net/facebook/.well-known/openid-configuration', {}, envWith());
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ code: 'not_found', status: 404, detail: 'unknown or unconfigured provider' });
  });
});

describe('the provider list', () => {
  it('lists only the providers this deployment holds a credential for, with their issuers', async () => {
    const app = createApp({ now: () => NOW });
    const res = await app.request('https://id.substrat.net/providers', {}, envWith({ GOOGLE_CLIENT_ID: undefined }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      providers: [
        {
          id: 'github',
          label: 'GitHub',
          issuer: 'https://id.substrat.net/github',
          endpoints: {
            issuer: 'https://id.substrat.net/github',
            authorization_endpoint: 'https://id.substrat.net/github/authorize',
            token_endpoint: 'https://id.substrat.net/github/token',
            userinfo_endpoint: 'https://id.substrat.net/github/userinfo',
          },
        },
      ],
    });
  });

  it('states the same endpoints as each provider’s own discovery document', async () => {
    const app = createApp({ now: () => NOW });
    const { providers } = (await (await app.request('https://id.substrat.net/providers', {}, envWith())).json()) as {
      providers: { id: string; endpoints: Record<string, string> }[];
    };
    expect(providers.map((p) => p.id)).toEqual(['google', 'github']);
    for (const p of providers) {
      const doc = (await (
        await app.request(`https://id.substrat.net/${p.id}/.well-known/openid-configuration`, {}, envWith())
      ).json()) as Record<string, string>;
      for (const [key, value] of Object.entries(p.endpoints)) expect(doc[key]).toBe(value);
    }
  });
});

describe('authorize', () => {
  it('sends the person to the upstream with the PLATFORM client and the relay callback', async () => {
    const app = createApp({ now: () => NOW });
    const client = await registerInstall();
    const { challenge } = await pkce();
    const res = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent('https://acme.global.substrat.run/api/auth/callback/platform-google')}` +
        `&state=tenant-state&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      envWith(),
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(location.searchParams.get('client_id')).toBe('platform-google-id');
    expect(location.searchParams.get('redirect_uri')).toBe('https://id.substrat.net/google/callback');
    // The tenant's own state never reaches the upstream; what travels is our flow id.
    expect(location.searchParams.get('state')).not.toBe('tenant-state');
    // Consent is remembered per (user, client), and this client is shared by every
    // install — so the account chooser is forced back in front of the person.
    expect(location.searchParams.get('prompt')).toBe('select_account');
  });

  it('renders rather than redirects when the client or its redirect URI is wrong', async () => {
    const app = createApp({ now: () => NOW });
    const client = await registerInstall();
    const { challenge } = await pkce();
    const unknown = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=nobody` +
        `&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      envWith(),
    );
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get('location')).toBeNull();

    const wrongUri = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent('https://evil.example/cb')}&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      envWith(),
    );
    expect(wrongUri.status).toBe(400);
    expect(wrongUri.headers.get('location')).toBeNull();
  });

  it('refuses a round with no PKCE, and says so at the client', async () => {
    const app = createApp({ now: () => NOW });
    const client = await registerInstall();
    const res = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent('https://acme.global.substrat.run/api/auth/callback/platform-google')}&state=s`,
      {},
      envWith(),
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin).toBe('https://acme.global.substrat.run');
    expect(location.searchParams.get('error')).toBe('invalid_request');
    expect(location.searchParams.get('state')).toBe('s');
  });

  it('turns a disabled install away — the per-install kill switch', async () => {
    const app = createApp({ now: () => NOW });
    const client = await registerInstall();
    await store.setClientDisabled(client.clientId, true);
    const { challenge } = await pkce();
    const res = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent('https://acme.global.substrat.run/api/auth/callback/platform-google')}` +
        `&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      envWith(),
    );
    expect(res.status).toBe(403);
  });

  it('stops one install from spending everyone else’s quota', async () => {
    const app = createApp({ now: () => NOW });
    const client = await registerInstall();
    const { challenge } = await pkce();
    const url =
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
      `&redirect_uri=${encodeURIComponent('https://acme.global.substrat.run/api/auth/callback/platform-google')}` +
      `&state=s&code_challenge=${challenge}&code_challenge_method=S256`;
    const env = envWith({ AUTHORIZE_RATE_LIMIT: '2' });
    expect((await app.request(url, {}, env)).status).toBe(302);
    expect((await app.request(url, {}, env)).status).toBe(302);
    const third = await app.request(url, {}, env);
    const location = new URL(third.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('temporarily_unavailable');
    expect(location.origin).toBe('https://acme.global.substrat.run');
  });
});

/** Drive a whole round and return what the tenant issuer would hold at the end of it. */
async function signInThroughGoogle(options: { nonce?: string } = {}) {
  const google = upstream(() => ({
    json: {
      access_token: 'upstream-access',
      id_token: fakeIdToken({
        sub: 'google-subject-1',
        email: 'person@example.com',
        email_verified: true,
        name: 'A Person',
        picture: 'https://example.com/a.png',
      }),
    },
  }));
  const app = createApp({ now: () => NOW, fetchImpl: google.fetch });
  const env = envWith();
  const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-google';
  const client = await registerInstall(redirectUri);
  const { verifier, challenge } = await pkce();

  const started = await app.request(
    `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}&state=tenant-state` +
      `&code_challenge=${challenge}&code_challenge_method=S256` +
      (options.nonce ? `&nonce=${options.nonce}` : ''),
    {},
    env,
  );
  const flowId = new URL(started.headers.get('location') ?? '').searchParams.get('state') ?? '';

  const back = await app.request(
    `https://id.substrat.net/google/callback?code=upstream-code&state=${flowId}`,
    {},
    env,
  );
  const returned = new URL(back.headers.get('location') ?? '');
  return { app, env, client, verifier, google, returned, redirectUri, flowId };
}

describe('the round trip', () => {
  it('returns the tenant to its own redirect with a code and its own state', async () => {
    const { returned, google } = await signInThroughGoogle();
    expect(returned.origin + returned.pathname).toBe(
      'https://acme.global.substrat.run/api/auth/callback/platform-google',
    );
    expect(returned.searchParams.get('state')).toBe('tenant-state');
    expect(returned.searchParams.get('code')).toBeTruthy();
    // The platform secret went to the upstream, and only to the upstream.
    expect(google.calls[0]?.body.get('client_secret')).toBe('platform-google-secret');
    expect(google.calls[0]?.body.get('redirect_uri')).toBe('https://id.substrat.net/google/callback');
  });

  it('mints an id_token the tenant can verify against the published JWKS', async () => {
    const { app, env, client, verifier, returned } = await signInThroughGoogle({ nonce: 'tenant-nonce' });
    const res = await app.request(
      'https://id.substrat.net/google/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: returned.searchParams.get('code') ?? '',
          redirect_uri: 'https://acme.global.substrat.run/api/auth/callback/platform-google',
          client_id: client.clientId,
          client_secret: client.clientSecret,
          code_verifier: verifier,
        }).toString(),
      },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id_token: string; access_token: string; token_type: string };
    expect(body.token_type).toBe('Bearer');

    const [rawHeader, rawPayload, rawSignature] = body.id_token.split('.') as [string, string, string];
    const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(rawPayload))) as Record<string, unknown>;
    expect(claims).toMatchObject({
      iss: 'https://id.substrat.net/google',
      aud: client.clientId,
      sub: 'google-subject-1',
      email: 'person@example.com',
      email_verified: true,
      name: 'A Person',
      nonce: 'tenant-nonce',
    });

    // Verified the way a relying party would: fetch the JWKS, import the key, check ES256.
    const jwks = (await (await app.request('https://id.substrat.net/google/jwks.json', {}, env)).json()) as {
      keys: (JsonWebKey & { kid: string })[];
    };
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(rawHeader))) as { kid: string; alg: string };
    const jwk = jwks.keys.find((k) => k.kid === header.kid);
    expect(header.alg).toBe('ES256');
    expect(jwk).toBeDefined();
    const key = await crypto.subtle.importKey('jwk', jwk!, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      b64urlDecode(rawSignature),
      new TextEncoder().encode(`${rawHeader}.${rawPayload}`),
    );
    expect(ok).toBe(true);

    const userinfo = await app.request(
      'https://id.substrat.net/google/userinfo',
      { headers: { authorization: `Bearer ${body.access_token}` } },
      env,
    );
    expect(await userinfo.json()).toMatchObject({ sub: 'google-subject-1', email: 'person@example.com' });
  });

  const redeem = async (
    over: Partial<Record<'code' | 'redirect_uri' | 'client_secret' | 'code_verifier', string>>,
    round: Awaited<ReturnType<typeof signInThroughGoogle>>,
    headers: Record<string, string> = {},
  ) =>
    round.app.request(
      'https://id.substrat.net/google/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: round.returned.searchParams.get('code') ?? '',
          redirect_uri: round.redirectUri,
          client_id: round.client.clientId,
          client_secret: round.client.clientSecret,
          code_verifier: round.verifier,
          ...over,
        }).toString(),
      },
      round.env,
    );

  it('redeems a code exactly once', async () => {
    const round = await signInThroughGoogle();
    expect((await redeem({}, round)).status).toBe(200);
    const replay = await redeem({}, round);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('refuses a verifier that does not match the challenge', async () => {
    const round = await signInThroughGoogle();
    const res = await redeem({ code_verifier: 'not-the-verifier-that-was-committed-to' }, round);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('refuses a redirect URI that differs from the one the code was issued for', async () => {
    const round = await signInThroughGoogle();
    const res = await redeem({ redirect_uri: 'https://acme.global.substrat.run/elsewhere' }, round);
    expect(res.status).toBe(400);
  });

  it('refuses a wrong client secret before it looks at the code', async () => {
    const round = await signInThroughGoogle();
    const res = await redeem({ client_secret: 'nearly-right' }, round);
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'invalid_client' });
    // and the code survives an authentication failure, so a typo costs nobody their sign-in
    expect((await redeem({}, round)).status).toBe(200);
  });

  it('reads the form credentials past a Basic header that carries no pair', async () => {
    const round = await signInThroughGoogle();
    expect((await redeem({}, round, { authorization: `Basic ${btoa('x')}` })).status).toBe(200);
  });

  it('completes a flow exactly once, so a replayed callback cannot mint a second code', async () => {
    const round = await signInThroughGoogle();
    // The very same callback again — the flow it names was consumed on the first pass.
    const again = await round.app.request(
      `https://id.substrat.net/google/callback?code=upstream-code&state=${round.flowId}`,
      {},
      round.env,
    );
    expect(again.status).toBe(400);
    expect(again.headers.get('location')).toBeNull();
  });

  it('refuses a callback naming a flow nobody started', async () => {
    const round = await signInThroughGoogle();
    const forged = await round.app.request(
      'https://id.substrat.net/google/callback?code=upstream-code&state=never-issued',
      {},
      round.env,
    );
    expect(forged.status).toBe(400);
  });
});

describe('github', () => {
  it('re-emits only the primary VERIFIED address, never the public profile one', async () => {
    const github = upstream((url) => {
      if (url.endsWith('/login/oauth/access_token')) return { json: { access_token: 'gh-token' } };
      if (url.endsWith('/user')) {
        return { json: { id: 4711, login: 'someone', name: 'Some One', email: 'public@example.com' } };
      }
      return {
        json: [
          { email: 'old@example.com', primary: false, verified: true },
          { email: 'unverified@example.com', primary: true, verified: false },
          { email: 'real@example.com', primary: true, verified: true },
        ],
      };
    });
    const app = createApp({ now: () => NOW, fetchImpl: github.fetch });
    const env = envWith();
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-github';
    const client = await store.registerClient({ name: 'An install', redirectUris: [redirectUri] }, NOW);
    const { verifier, challenge } = await pkce();
    const started = await app.request(
      `https://id.substrat.net/github/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      env,
    );
    const flowId = new URL(started.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = await app.request(`https://id.substrat.net/github/callback?code=c&state=${flowId}`, {}, env);
    const code = new URL(back.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const token = await app.request(
      'https://id.substrat.net/github/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
          code_verifier: verifier,
        }).toString(),
      },
      env,
    );
    const { id_token } = (await token.json()) as { id_token: string };
    const claims = JSON.parse(
      new TextDecoder().decode(b64urlDecode(id_token.split('.')[1] as string)),
    ) as Record<string, unknown>;
    expect(claims).toMatchObject({ sub: '4711', email: 'real@example.com', email_verified: true, name: 'Some One' });
  });
});

describe('apple', () => {
  it('signs its own client secret and keeps the name that only arrives once', async () => {
    const apple = upstream(() => ({
      json: { id_token: fakeIdToken({ sub: 'apple-subject', email: 'a@privaterelay.appleid.com', email_verified: 'true' }) },
    }));
    const app = createApp({ now: () => NOW, fetchImpl: apple.fetch });
    const env = envWith({
      APPLE_CLIENT_ID: 'net.substrat.relay',
      APPLE_TEAM_ID: 'TEAM123456',
      APPLE_KEY_ID: 'KEY1234567',
      APPLE_PRIVATE_KEY: await pkcs8Pem(),
    });
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-apple';
    const client = await store.registerClient({ name: 'An install', redirectUris: [redirectUri] }, NOW);
    const { verifier, challenge } = await pkce();

    const started = await app.request(
      `https://id.substrat.net/apple/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      env,
    );
    // Apple will not return a name or an email to a plain redirect response mode.
    expect(new URL(started.headers.get('location') ?? '').searchParams.get('response_mode')).toBe('form_post');
    const flowId = new URL(started.headers.get('location') ?? '').searchParams.get('state') ?? '';

    const back = await app.request(
      'https://id.substrat.net/apple/callback',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: 'apple-code',
          state: flowId,
          user: JSON.stringify({ name: { firstName: 'Ada', lastName: 'Lovelace' } }),
        }).toString(),
      },
      env,
    );
    const code = new URL(back.headers.get('location') ?? '').searchParams.get('code') ?? '';

    // The client secret Apple was sent is a freshly signed ES256 assertion, not a stored string.
    const assertion = apple.calls[0]?.body.get('client_secret') ?? '';
    const [header, payload] = assertion.split('.') as [string, string];
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(header)))).toMatchObject({ alg: 'ES256', kid: 'KEY1234567' });
    expect(JSON.parse(new TextDecoder().decode(b64urlDecode(payload)))).toMatchObject({
      iss: 'TEAM123456',
      sub: 'net.substrat.relay',
      aud: 'https://appleid.apple.com',
    });

    const token = await app.request(
      'https://id.substrat.net/apple/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: client.clientId,
          client_secret: client.clientSecret,
          code_verifier: verifier,
        }).toString(),
      },
      env,
    );
    const { id_token } = (await token.json()) as { id_token: string };
    const claims = JSON.parse(
      new TextDecoder().decode(b64urlDecode(id_token.split('.')[1] as string)),
    ) as Record<string, unknown>;
    // The string "true" Apple sends becomes a boolean, because a trusted-email decision
    // downstream reads this field and "false" is truthy.
    expect(claims).toMatchObject({ sub: 'apple-subject', email_verified: true, name: 'Ada Lovelace' });
  });
});

describe('the platform surface', () => {
  it('registers a client only for the platform', async () => {
    const app = createApp({ now: () => NOW });
    const body = JSON.stringify({ name: 'An install', redirectUris: ['https://acme.global.substrat.run/cb'] });

    const anonymous = await app.request(
      'https://id.substrat.net/internal/clients',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body },
      envWith(),
    );
    const withCredential = await app.request(
      'https://id.substrat.net/internal/clients',
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': 'platform-secret' }, body },
      envWith({ PLATFORM_SECRET: 'platform-secret' } as never),
    );
    expect([anonymous.status, withCredential.status]).toEqual([403, 403]);
    expect(anonymous.headers.get('content-type')).toBe('application/problem+json');
    expect(await anonymous.json()).toMatchObject({ code: 'forbidden', status: 403 });

    const authorized = await app.request(
      'https://id.substrat.net/internal/clients',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      },
      atTheDoor(),
    );
    expect(authorized.status).toBe(201);
    const created = (await authorized.json()) as { clientId: string; clientSecret: string };
    expect(created.clientId).toBeTruthy();
    expect(await store.verifyClientSecret(created.clientId, created.clientSecret)).toBe(true);
  });

  it('admits a call through the platform’s own door with no credential', async () => {
    const list = (env: Parameters<typeof envWith>[0]) => createApp({ now: () => NOW }).request('https://id.substrat.net/internal/clients', {}, envWith(env));
    expect((await list({ [PLATFORM_DOOR]: true })).status).toBe(200);
    // The door is a symbol: nothing a deploy or a request can name opens it.
    expect((await list({ 'platform door': true } as never)).status).toBe(403);
  });

  it('refuses a redirect URI that is not https, and one carrying a fragment', async () => {
    const app = createApp({ now: () => NOW });
    for (const uri of ['http://acme.example/cb', 'https://acme.example/cb#x']) {
      const res = await app.request(
        'https://id.substrat.net/internal/clients',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'An install', redirectUris: [uri] }),
        },
        atTheDoor(),
      );
      expect(res.status).toBe(400);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(await res.json()).toMatchObject({ code: 'validation_failed', detail: expect.stringContaining(uri) });
    }
  });

  const json = { 'content-type': 'application/json' };
  const ensure = (app: ReturnType<typeof createApp>, ref: string, body: unknown, env = atTheDoor()) =>
    app.request(
      `https://id.substrat.net/internal/clients/by-ref/${ref}`,
      { method: 'PUT', headers: json, body: JSON.stringify(body) },
      env,
    );

  it('ensures one client per install ref: 201 with the secret, then 200 without it', async () => {
    const app = createApp({ now: () => NOW });
    const first = await ensure(app, 'scope:01ABC', {
      name: 'An install',
      redirectUris: ['https://acme.global.substrat.run/api/auth/callback/github-relay'],
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { clientId: string; clientSecret: string; created: boolean };
    expect(created.created).toBe(true);
    expect(await store.verifyClientSecret(created.clientId, created.clientSecret)).toBe(true);

    const again = await ensure(app, 'scope:01ABC', {
      name: 'An install',
      redirectUris: [
        'https://acme.global.substrat.run/api/auth/callback/github-relay',
        'https://login.acme.example/api/auth/callback/github-relay',
      ],
    });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({
      clientId: created.clientId,
      clientSecret: null,
      created: false,
      disabled: false,
      generation: 1,
    });
    expect((await store.getClient(created.clientId))?.redirectUris).toHaveLength(2);
    expect(await store.verifyClientSecret(created.clientId, created.clientSecret)).toBe(true);
  });

  it('ensures only for the platform, and refuses a bad ref or redirect URI', async () => {
    const app = createApp({ now: () => NOW });
    const body = { name: 'An install', redirectUris: ['https://acme.example/cb'] };
    expect((await ensure(app, 'scope:01', body, envWith())).status).toBe(403);
    expect((await ensure(app, encodeURIComponent('has space'), body)).status).toBe(400);
    expect((await ensure(app, 'scope:01', { name: 'x', redirectUris: ['http://acme.example/cb'] })).status).toBe(400);
    expect(await store.listClients()).toEqual([]);
  });

  it('takes a callback per provider per hostname, past the old cap of ten', async () => {
    const app = createApp({ now: () => NOW });
    const redirectUris = ['a', 'b', 'c', 'd'].flatMap((host) =>
      ['google', 'github', 'apple'].map((p) => `https://${host}.example/api/auth/callback/${p}-relay`),
    );
    expect((await ensure(app, 'scope:01', { name: 'An install', redirectUris })).status).toBe(201);
  });

  it('rotates a client secret for the platform only, at the generation the caller saw, under a lease', async () => {
    const app = createApp({ now: () => NOW });
    const { clientId, clientSecret } = await registerInstall();
    const rotate = (generation: unknown, env = atTheDoor()) =>
      app.request(
        `https://id.substrat.net/internal/clients/${clientId}/secret`,
        { method: 'POST', headers: json, body: JSON.stringify({ generation }) },
        env,
      );
    expect((await rotate(1, envWith())).status).toBe(403);
    const res = await rotate(1);
    expect(res.status).toBe(200);
    const rotated = (await res.json()) as { clientSecret: string; generation: number; lease: string };
    expect(rotated).toMatchObject({ generation: 2, lease: expect.any(String) });
    expect(await store.verifyClientSecret(clientId, rotated.clientSecret)).toBe(true);
    expect(await store.verifyClientSecret(clientId, clientSecret)).toBe(false);

    // While that secret is being delivered, no other rotation of the client is made.
    const busy = await rotate(2);
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ code: 'conflict' });
    const release = (lease: string) =>
      app.request(
        `https://id.substrat.net/internal/clients/${clientId}/rotation-lease/${lease}`,
        { method: 'DELETE' },
        atTheDoor(),
      );
    expect(await (await release('someone-else')).json()).toEqual({ released: false });
    expect(await (await release(rotated.lease)).json()).toEqual({ released: true });
    // Once it is given back, a caller that saw the generation before it is told it moved on.
    const moved = await rotate(1);
    expect(moved.status).toBe(412);
    expect(await moved.json()).toMatchObject({ code: 'precondition_failed', detail: 'the client’s secret is at generation 2, not 1' });
    expect(await store.verifyClientSecret(clientId, rotated.clientSecret)).toBe(true);
  });

  it('answers an unknown /internal path with a problem document by status alone, never a page', async () => {
    const app = createApp({ now: () => NOW });
    const res = await app.request(
      'https://id.substrat.net/internal/nothing',
      {},
      atTheDoor(),
    );
    expect(res.status).toBe(501);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    // The closed taxonomy has no code for a 501, so the body claims none.
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'about:blank', status: 501, detail: 'not implemented' });
    expect(body).not.toHaveProperty('code');
  });
});

describe('refusals outside the OAuth protocol', () => {
  /**
   * Each answers a problem document by taxonomy code (#113), and `error` stays the copy of
   * `detail` a reader that still takes `error` reads. The sentence is held exactly.
   */
  const required = 'name and redirectUris are required';
  const valid = { name: 'An install', redirectUris: ['https://acme.example/cb'] };
  it.each<{ name: string; method: string; path: string; body?: unknown; status: number; code: string; detail: string }>([
    { name: 'JWKS for an unknown provider', method: 'GET', path: '/facebook/jwks.json', status: 404, code: 'not_found', detail: 'unknown or unconfigured provider' },
    { name: '/userinfo for an unknown provider', method: 'GET', path: '/facebook/userinfo', status: 404, code: 'not_found', detail: 'unknown provider' },
    { name: 'a registration missing its input', method: 'POST', path: '/internal/clients', body: {}, status: 400, code: 'validation_failed', detail: required },
    { name: 'an ensure under a bad ref', method: 'PUT', path: '/internal/clients/by-ref/has%20space', body: valid, status: 400, code: 'validation_failed', detail: 'ref must be 1-128 characters of [A-Za-z0-9:._-]' },
    { name: 'an ensure missing its input', method: 'PUT', path: '/internal/clients/by-ref/scope:01', body: {}, status: 400, code: 'validation_failed', detail: required },
    {
      name: 'an ensure with a redirect URI that is not https',
      method: 'PUT',
      path: '/internal/clients/by-ref/scope:01',
      body: { name: 'x', redirectUris: ['http://acme.example/cb'] },
      status: 400,
      code: 'validation_failed',
      detail: 'redirect URIs must be https (or http on loopback) and carry no fragment: http://acme.example/cb',
    },
    { name: 'a secret rotation for no such client', method: 'POST', path: '/internal/clients/nobody/secret', body: { generation: 1 }, status: 404, code: 'not_found', detail: 'no such client' },
    {
      name: 'a secret rotation that names no generation',
      method: 'POST',
      path: '/internal/clients/nobody/secret',
      body: {},
      status: 400,
      code: 'validation_failed',
      detail: 'generation is required: the secret generation the caller saw as current',
    },
    { name: 'a suspension of no such client', method: 'POST', path: '/internal/clients/nobody/disabled', body: { disabled: true }, status: 404, code: 'not_found', detail: 'no such client' },
    { name: 'a deletion of no such client', method: 'DELETE', path: '/internal/clients/nobody', status: 404, code: 'not_found', detail: 'no such client' },
    // Hono's own answer here is a text 404.
    { name: 'a path no route answers', method: 'GET', path: '/nothing/here', status: 404, code: 'not_found', detail: 'no such route' },
  ])('answers $name as a problem document', async ({ method, path, body, status, code, detail }) => {
    const res = await createApp({ now: () => NOW }).request(
      `https://id.substrat.net${path}`,
      {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      atTheDoor(),
    );
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ code, status, detail, error: detail });
  });
});

describe('a throw no route caught', () => {
  it('is a bare internal problem, carrying none of the thrown message', async () => {
    const failing = { ...store, signingKey: () => Promise.reject(new Error('storage exploded: secret detail')) };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await createApp({ now: () => NOW }).request(
        'https://id.substrat.net/google/jwks.json',
        {},
        envWith({ RELAY: namespaceOf(failing) as unknown as Env['RELAY'] }),
      );
      expect(res.status).toBe(500);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ code: 'internal', status: 500 });
      expect(JSON.stringify(body)).not.toContain('secret detail');
      expect(logged).toHaveBeenCalledOnce();
    } finally {
      logged.mockRestore();
    }
  });
});

describe('rounds that must not interfere', () => {
  it('lets two people sign in at once, seconds apart', async () => {
    // The bug this pins cost the FIRST of two overlapping sign-ins its round: a second
    // `/authorize` swept the first one's flow, and the person came back to "this sign-in
    // round has expired". Nothing about it was visible with a frozen clock.
    let clock = NOW;
    const google = upstream(() => ({ json: { id_token: fakeIdToken({ sub: 'subject', email: 'a@example.com' }) } }));
    const app = createApp({ now: () => clock, fetchImpl: google.fetch });
    const env = envWith();
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-google';
    const client = await registerInstall(redirectUri);
    const { challenge } = await pkce();
    const start = async () => {
      const res = await app.request(
        `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
          `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
        {},
        env,
      );
      return new URL(res.headers.get('location') ?? '').searchParams.get('state') ?? '';
    };

    const first = await start();
    clock += 1_500;
    const second = await start();
    clock += 1_500;

    for (const flowId of [first, second]) {
      const back = await app.request(`https://id.substrat.net/google/callback?code=c&state=${flowId}`, {}, env);
      expect(new URL(back.headers.get('location') ?? '').searchParams.get('code')).toBeTruthy();
    }
  });

  it('cannot spend one provider\u2019s round at another\u2019s callback', async () => {
    // A leaked flow id replayed at a different provider must MISS, not be consumed and
    // then rejected: consuming it would destroy the round it belongs to, and would make
    // the relay spend the platform's credentials at an upstream nobody chose.
    const google = upstream(() => ({ json: { id_token: fakeIdToken({ sub: 'subject' }) } }));
    const app = createApp({ now: () => NOW, fetchImpl: google.fetch });
    const env = envWith();
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-google';
    const client = await registerInstall(redirectUri);
    const { challenge } = await pkce();
    const started = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      env,
    );
    const flowId = new URL(started.headers.get('location') ?? '').searchParams.get('state') ?? '';

    const crossed = await app.request(`https://id.substrat.net/github/callback?code=c&state=${flowId}`, {}, env);
    expect(crossed.status).toBe(400);
    // No upstream exchange was attempted with anyone's credentials...
    expect(google.calls).toHaveLength(0);
    // ...and the round it belongs to still completes.
    const back = await app.request(`https://id.substrat.net/google/callback?code=c&state=${flowId}`, {}, env);
    expect(new URL(back.headers.get('location') ?? '').searchParams.get('code')).toBeTruthy();
  });
});

describe('bad input at the token endpoint', () => {
  it('answers a malformed Basic credential with 401, not 500', async () => {
    const app = createApp({ now: () => NOW });
    const res = await app.request(
      'https://id.substrat.net/google/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ###not-base64###' },
        body: 'grant_type=authorization_code&code=x',
      },
      envWith(),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'invalid_client' });
  });
});

describe('bad input at /userinfo', () => {
  /**
   * `/userinfo` is the one surface an attacker-supplied string reaches the verifier
   * through, so every way of being wrong has to answer 401; two of them used to answer
   * something else. RFC 6750 §3: the OAuth error travels in `WWW-Authenticate`, and the body
   * is a problem document (#113). §3.1: a request that carried no bearer gets the bare
   * challenge, and every bad token the same `invalid_token` one. The detail is held exactly,
   * so nothing the caller sent rides into it.
   */
  it.each([
    ['no bearer at all', {}, 'Bearer', 'no bearer token was presented'],
    // `atob` throws `InvalidCharacterError` on these, which used to escape the handler.
    [
      'a bearer token that is not base64',
      { authorization: 'Bearer ###.###.###' },
      'Bearer error="invalid_token"',
      'the bearer token is invalid or has expired',
    ],
  ])('answers %s with 401 and the matching challenge, not 500', async (_name, headers, challenge, detail) => {
    const app = createApp({ now: () => NOW });
    const res = await app.request('https://id.substrat.net/google/userinfo', { headers }, envWith());
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(challenge);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ code: 'unauthenticated', status: 401, detail, error: detail });
  });

  it('refuses a relay-signed token whose issuer is another provider', async () => {
    const app = createApp({ now: () => NOW });
    const key = await store.signingKey();
    /**
     * One key signs every provider's tokens, so a token minted for `/github` is a valid
     * signature at `/google`. Only the `(iss, aud)` pair says which surface it belongs to.
     */
    const token = await signJwt(key, {
      iss: 'https://id.substrat.net/github',
      aud: 'https://id.substrat.net/google/userinfo',
      sub: 'github-subject-1',
      iat: Math.floor(NOW / 1000),
      exp: Math.floor(NOW / 1000) + 300,
    });
    const res = await app.request(
      'https://id.substrat.net/google/userinfo',
      { headers: { authorization: `Bearer ${token}` } },
      envWith(),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer error="invalid_token"');
    expect(await res.json()).toMatchObject({
      code: 'unauthenticated',
      detail: 'the bearer token is invalid or has expired',
    });
  });
});

describe('the rate limit setting', () => {
  it('treats anything that is not a positive number as the default, never as no limit', () => {
    expect(rateLimitOf('5')).toBe(5);
    // A typo used to read as NaN, which removed the limit the setting exists to impose.
    expect(rateLimitOf('twelve')).toBe(120);
    expect(rateLimitOf('')).toBe(120);
    expect(rateLimitOf(undefined)).toBe(120);
    expect(rateLimitOf('-1')).toBe(120);
  });
});

describe('failures that must not become dead ends', () => {
  it('sends an unreachable upstream back to the install, not a 500 at the relay', async () => {
    // The flow is already spent by the time the exchange runs, so a throw here would be a
    // page on the relay's own origin with no route back to the app the person came from.
    const failing = (async () => {
      throw new Error('connect ECONNREFUSED');
    }) as unknown as typeof globalThis.fetch;
    const app = createApp({ now: () => NOW, fetchImpl: failing });
    const env = envWith();
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-google';
    const client = await registerInstall(redirectUri);
    const { challenge } = await pkce();
    const started = await app.request(
      `https://id.substrat.net/google/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      env,
    );
    const flowId = new URL(started.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const back = await app.request(`https://id.substrat.net/google/callback?code=c&state=${flowId}`, {}, env);
    expect(back.status).toBe(302);
    const location = new URL(back.headers.get('location') ?? '');
    expect(location.origin).toBe('https://acme.global.substrat.run');
    expect(location.searchParams.get('error')).toBe('server_error');
  });

  it('honours the kill switch at the token endpoint, not only at authorize', async () => {
    // Otherwise suspending an install still hands it a ten-minute id_token for every code
    // minted in the preceding minute.
    const round = await signInThroughGoogle();
    await store.setClientDisabled(round.client.clientId, true);
    const res = await round.app.request(
      'https://id.substrat.net/google/token',
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: round.returned.searchParams.get('code') ?? '',
          redirect_uri: round.redirectUri,
          client_id: round.client.clientId,
          client_secret: round.client.clientSecret,
          code_verifier: round.verifier,
        }).toString(),
      },
      round.env,
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'invalid_client' });
  });

  it('forces GitHub to show its account picker too, in the one spelling GitHub documents', async () => {
    const app = createApp({ now: () => NOW });
    const redirectUri = 'https://acme.global.substrat.run/api/auth/callback/platform-github';
    const client = await store.registerClient({ name: 'An install', redirectUris: [redirectUri] }, NOW);
    const { challenge } = await pkce();
    const res = await app.request(
      `https://id.substrat.net/github/authorize?response_type=code&client_id=${client.clientId}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}&state=s&code_challenge=${challenge}&code_challenge_method=S256`,
      {},
      envWith(),
    );
    // `select_account` is the only value GitHub documents. OIDC's `consent` is silently
    // dropped there, which reads as a forced screen in our source and is none in practice —
    // so this pins the spelling, not merely the presence of a prompt.
    expect(new URL(res.headers.get('location') ?? '').searchParams.get('prompt')).toBe(
      'select_account',
    );
  });
});
