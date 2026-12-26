import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createLocalJWKSet, decodeJwt, type JSONWebKeySet } from 'jose';
import { oidcAuthProvider } from '@substrat-run/vertical-auth/oidc';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { apiResourceOf, mcpResourceOf, OUTSIDE_CLIENTS_CONFIG_PREFIX, scopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import type { SqlExec } from '../src/introspect.js';
import { parseResourcesEntry, RESOURCES_KEY_PREFIX, syncPlatformResources } from '../src/resources.js';
import { putDeliveredConfig } from '../src/settings.js';
import {
  apiResourceRefusal,
  isOutsideClientsEntry,
  outsideApiGateOf,
  parseOutsideClientsEntry,
} from '../src/outside-clients.js';

/**
 * An app outside Substrat reaches a vertical's API only when the vertical's tenant listed it
 * (#4395, step 2). The API is a resource of its own, `https://<host>/api`. The issuer lets any of
 * its clients ask for any registered resource (`enforcePerClientResources: false`, for MCP), so the
 * API's resource has a check of its own beside that setting: at `/authorize`, before the person is
 * asked anything, and at `/token`, on the audience actually minted, so a code or a refresh token
 * issued while the app was listed stops working once it is not.
 *
 * An app that is not listed learns nothing it could not learn today: it gets the answer a resource
 * nobody registered gets, byte for byte.
 */

const ORIGIN = 'http://localhost:8877';
const USER = { email: 'member@auth.test', password: 'member-demo-pass', name: 'A Member' };
const CLIENT_REDIRECT = 'https://portal.example/callback';

const DESK_A = 'https://desk-a.example';
const DESK_B = 'https://desk-b.example';
const APP_A = scopeId.parse(ulid());
const APP_B = scopeId.parse(ulid());
const API_A = apiResourceOf(DESK_A);
const API_B = apiResourceOf(DESK_B);

let db: Database.Database;
let sql: SqlExec;
let auth: Auth;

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

const call = (path: string, init?: RequestInit): Promise<Response> => auth.handler(new Request(`${ORIGIN}${path}`, init) as never);

/** The platform's registration of an app's resources (`resources.ts`). */
function register(app: string, identifiers: string[]) {
  syncPlatformResources(sql, parseResourcesEntry(`${RESOURCES_KEY_PREFIX}${app}`, JSON.stringify(identifiers)), Date.now());
}

/** The tenant's list of outside apps, delivered as `auth-do.ts` stores it. */
function list(app: string, clientIds: string[] | '') {
  const key = `${OUTSIDE_CLIENTS_CONFIG_PREFIX}${app}`;
  const value = clientIds === '' ? '' : JSON.stringify(clientIds);
  parseOutsideClientsEntry(key, value);
  putDeliveredConfig(sql, [{ key, value }]);
}

function build(withGate = true): Auth {
  return buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
    ...(withGate ? { outsideApi: outsideApiGateOf(sql) } : {}),
  });
}

beforeEach(async () => {
  db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  sql = sqlExecOf(db);
  auth = build();
  await auth.api.signUpEmail({ body: USER });
  register(APP_A, [mcpResourceOf(DESK_A), API_A]);
  register(APP_B, [mcpResourceOf(DESK_B), API_B]);
});

function base64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(digest) };
}

/** An outside app with no public address, registered the RFC 7591 way for the test's sake. */
async function registerClient(): Promise<string> {
  const res = await call('/api/auth/oauth2/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Portal',
      redirect_uris: [CLIENT_REDIRECT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

const NAVIGATE = { 'sec-fetch-mode': 'navigate' } as const;
const FROM_FETCH = { 'content-type': 'application/json', 'sec-fetch-mode': 'cors' } as const;

async function authorize(clientId: string, challenge: string, resource: string) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CLIENT_REDIRECT,
    scope: 'openid profile offline_access',
    state: 'st',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource,
  });
  const res = await call(`/api/auth/oauth2/authorize?${q.toString()}`, { headers: NAVIGATE });
  expect(res.status).toBe(302);
  const location = res.headers.get('location') ?? '';
  const error = location.startsWith(CLIENT_REDIRECT) ? new URL(location).searchParams : null;
  return { location, error: error?.get('error') ?? null };
}

/** Sign in, consent, and redeem — `beforeRedeem` runs between the consent and the code's redemption. */
async function tokensFor(clientId: string, resource: string, beforeRedeem?: () => void) {
  const { verifier, challenge } = await pkce();
  const first = await authorize(clientId, challenge, resource);
  expect(first.location.startsWith('/login?')).toBe(true);
  const oauthQuery = new URL(`http://x${first.location}`).search.replace(/^\?/, '');
  const signIn = await call('/api/auth/sign-in/email', {
    method: 'POST',
    headers: FROM_FETCH,
    body: JSON.stringify({ email: USER.email, password: USER.password, oauth_query: oauthQuery }),
  });
  const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0] ?? '').join('; ');
  const toConsent = (await signIn.json()) as { url: string };
  // A person who consented before goes straight back with a code.
  const withCode = toConsent.url.startsWith('/consent?')
    ? ((await (
        await call('/api/auth/oauth2/consent', {
          method: 'POST',
          headers: { ...FROM_FETCH, cookie },
          body: JSON.stringify({ accept: true, oauth_query: new URL(`http://x${toConsent.url}`).search.replace(/^\?/, '') }),
        })
      ).json()) as { url: string }).url
    : toConsent.url;
  const code = new URL(withCode).searchParams.get('code') ?? '';
  expect(code).toBeTruthy();
  beforeRedeem?.();
  return call('/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: CLIENT_REDIRECT,
      code_verifier: verifier,
      client_id: clientId,
      resource,
    }).toString(),
  });
}

const refresh = (clientId: string, token: string) =>
  call('/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: clientId }).toString(),
  });

describe("a vertical's API, held to its tenant's list of outside apps", () => {
  it('refuses an app nobody listed before the person is asked, with the answer an unregistered resource gets', async () => {
    const clientId = await registerClient();
    const { challenge } = await pkce();
    const refused = await authorize(clientId, challenge, API_A);
    expect(refused.error).toBe('invalid_target');
    // The same request once nothing registers the API: not one byte apart.
    register(APP_A, [mcpResourceOf(DESK_A)]);
    expect((await authorize(clientId, challenge, API_A)).location).toBe(refused.location);
    // The app's MCP endpoint is not held to the list.
    expect((await authorize(clientId, challenge, mcpResourceOf(DESK_A))).location.startsWith('/login?')).toBe(true);
  });

  it("signs a listed app's person in and mints a token for this API, and not for another app's", async () => {
    const clientId = await registerClient();
    list(APP_A, [clientId]);
    const res = await tokensFor(clientId, API_A);
    expect(res.status).toBe(200);
    const { access_token } = (await res.json()) as { access_token: string };
    const aud = decodeJwt(access_token).aud;
    expect(Array.isArray(aud) ? aud : [aud]).toContain(API_A);
    // A vertical on this team issuer, as a hosted one verifies a bearer: desk A takes it as the
    // person, on any route of its API; desk B does not.
    const jwks = (await (await call('/api/auth/jwks')).json()) as JSONWebKeySet;
    const verifier = oidcAuthProvider({
      issuer: ORIGIN,
      keys: createLocalJWKSet(jwks),
      clientId: 'desk-a-own-client',
      resourceOf: (origin) => mcpResourceOf(origin),
      apiResourceOf: (origin) => apiResourceOf(origin),
    });
    const headers = new Headers({ authorization: `Bearer ${access_token}` });
    expect((await verifier.resolve(headers, `${DESK_A}/api/tickets`))?.sub).toBe(decodeJwt(access_token).sub);
    expect(await verifier.resolve(headers, `${DESK_B}/api/tickets`)).toBeNull();
    expect((await authorize(clientId, (await pkce()).challenge, API_B)).error).toBe('invalid_target');
  });

  it('takes the list as it is at redemption and at every refresh', async () => {
    const clientId = await registerClient();
    list(APP_A, [clientId]);
    const delistedMidway = await tokensFor(clientId, API_A, () => list(APP_A, ''));
    expect(delistedMidway.status).toBe(400);
    expect(await delistedMidway.json()).toEqual({ error: 'invalid_target', error_description: `requested resource ${API_A} is not configured` });

    list(APP_A, [clientId]);
    const granted = (await (await tokensFor(clientId, API_A)).json()) as { refresh_token: string };
    list(APP_A, []);
    const refused = await refresh(clientId, granted.refresh_token);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe('invalid_target');
    // The refresh token the refused grant wrote is gone, so listing the app again does not revive it.
    list(APP_A, [clientId]);
    expect((await refresh(clientId, granted.refresh_token)).status).toBe(400);
  });

  it("leaves an operator's own API on an origin the platform serves no app at alone", async () => {
    const operatorApi = 'https://billing.example/api';
    db.prepare(`INSERT INTO oauth_resource (id, identifier, name, created_at, updated_at) VALUES ('r1', ?, 'Billing', 1, 1)`).run(operatorApi);
    const clientId = await registerClient();
    expect((await authorize(clientId, (await pkce()).challenge, operatorApi)).location.startsWith('/login?')).toBe(true);
  });

  it('refuses every API resource on an issuer built without the gate', async () => {
    const clientId = await registerClient();
    list(APP_A, [clientId]);
    auth = build(false);
    expect((await authorize(clientId, (await pkce()).challenge, API_A)).error).toBe('invalid_target');
  });
});

/**
 * The person is asked again when an app they consented to also asks for this API (#4395, the
 * owner's decision of 2026-12-24). The plugin re-asks at `/authorize` when a resource is missing
 * from the stored consent, but its token endpoint does not hold a code or a refresh token that
 * stored no resource to anything: either could name the API at redemption and get it. So `/token`
 * holds every API audience it mints to the person's stored consent.
 */
describe("the person's consent to a vertical's API", () => {
  /** A signed-in browser, holding the person's session cookie. */
  async function signedIn(): Promise<string> {
    const res = await call('/api/auth/sign-in/email', {
      method: 'POST',
      headers: FROM_FETCH,
      body: JSON.stringify({ email: USER.email, password: USER.password }),
    });
    expect(res.status).toBe(200);
    return res.headers.getSetCookie().map((c) => c.split(';')[0] ?? '').join('; ');
  }

  /** `/authorize` in that browser: where it sends the person next. */
  async function ask(cookie: string, clientId: string, challenge: string, resource?: string): Promise<string> {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CLIENT_REDIRECT,
      scope: 'openid profile offline_access',
      state: 'st',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    if (resource) q.set('resource', resource);
    const res = await call(`/api/auth/oauth2/authorize?${q.toString()}`, { headers: { ...NAVIGATE, cookie } });
    expect(res.status).toBe(302);
    return res.headers.get('location') ?? '';
  }

  /** Accept the consent page `location` shows; the code it leads to. */
  async function consent(cookie: string, location: string): Promise<string> {
    expect(location.startsWith('/consent?')).toBe(true);
    const res = await call('/api/auth/oauth2/consent', {
      method: 'POST',
      headers: { ...FROM_FETCH, cookie },
      body: JSON.stringify({ accept: true, oauth_query: new URL(`http://x${location}`).search.replace(/^\?/, '') }),
    });
    return codeOf(((await res.json()) as { url: string }).url);
  }

  function codeOf(location: string): string {
    expect(location.startsWith(CLIENT_REDIRECT)).toBe(true);
    const code = new URL(location).searchParams.get('code') ?? '';
    expect(code).toBeTruthy();
    return code;
  }

  const redeem = (clientId: string, code: string, verifier: string, resource?: string) =>
    call('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: CLIENT_REDIRECT,
        code_verifier: verifier,
        client_id: clientId,
        ...(resource ? { resource } : {}),
      }).toString(),
    });

  const refreshFor = (clientId: string, token: string, resource: string) =>
    call('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: clientId, resource }).toString(),
    });

  const NOT_CONSENTED = { error: 'invalid_target', error_description: 'requested resource not authorized' };

  /** A listed app the person consented to without the API, and a browser signed in to it. */
  async function consentedWithoutApi() {
    const clientId = await registerClient();
    list(APP_A, [clientId]);
    const cookie = await signedIn();
    const { verifier, challenge } = await pkce();
    const code = await consent(cookie, await ask(cookie, clientId, challenge));
    return { clientId, cookie, code, verifier };
  }

  it('asks again when the app also asks for the API, and not once the consent covers it', async () => {
    const { clientId, cookie } = await consentedWithoutApi();
    // Without the API the earlier consent holds: straight back with a code.
    codeOf(await ask(cookie, clientId, (await pkce()).challenge));
    const { verifier, challenge } = await pkce();
    const code = await consent(cookie, await ask(cookie, clientId, challenge, API_A));
    expect((await redeem(clientId, code, verifier, API_A)).status).toBe(200);
    codeOf(await ask(cookie, clientId, (await pkce()).challenge, API_A));
  });

  it('never redeems a code for the API that the person consented to without it', async () => {
    const { clientId, code, verifier } = await consentedWithoutApi();
    const res = await redeem(clientId, code, verifier, API_A);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(NOT_CONSENTED);
  });

  it('never refreshes into the API, and the refresh token that tried is spent, replay window included', async () => {
    const { clientId, code, verifier } = await consentedWithoutApi();
    const { refresh_token } = (await (await redeem(clientId, code, verifier)).json()) as { refresh_token: string };
    const res = await refreshFor(clientId, refresh_token, API_A);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(NOT_CONSENTED);
    expect((await refreshFor(clientId, refresh_token, API_A)).status).toBe(400);
  });

  it('stops the API at the next refresh once the person revokes the consent, and asks again', async () => {
    const clientId = await registerClient();
    list(APP_A, [clientId]);
    const cookie = await signedIn();
    const { verifier, challenge } = await pkce();
    const code = await consent(cookie, await ask(cookie, clientId, challenge, API_A));
    const { refresh_token } = (await (await redeem(clientId, code, verifier, API_A)).json()) as { refresh_token: string };
    const consents = (await (await call('/api/auth/oauth2/get-consents', { headers: { cookie } })).json()) as { id: string }[];
    expect(consents).toHaveLength(1);
    const revoked = await call('/api/auth/oauth2/delete-consent', {
      method: 'POST',
      headers: { ...FROM_FETCH, cookie },
      body: JSON.stringify({ id: consents[0]?.id }),
    });
    expect(revoked.status).toBe(200);
    const res = await refreshFor(clientId, refresh_token, API_A);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(NOT_CONSENTED);
    expect((await ask(cookie, clientId, (await pkce()).challenge, API_A)).startsWith('/consent?')).toBe(true);
  });

  it('asks even for a client an administrator set to skip the consent screen', async () => {
    const clientId = await registerClient();
    db.prepare('UPDATE oauth_client SET skip_consent = 1 WHERE client_id = ?').run(clientId);
    list(APP_A, [clientId]);
    const cookie = await signedIn();
    // Its own sign-in still skips the screen.
    codeOf(await ask(cookie, clientId, (await pkce()).challenge));
    const { verifier, challenge } = await pkce();
    const code = await consent(cookie, await ask(cookie, clientId, challenge, API_A));
    expect((await redeem(clientId, code, verifier, API_A)).status).toBe(200);
    codeOf(await ask(cookie, clientId, (await pkce()).challenge, API_A));
  });
});

describe('the delivered list', () => {
  const key = `${OUTSIDE_CLIENTS_CONFIG_PREFIX}${APP_A}`;

  it('takes client ids and CIMD addresses, and "" as none', () => {
    expect(isOutsideClientsEntry(key)).toBe(true);
    expect(parseOutsideClientsEntry(key, JSON.stringify(['abc123', 'https://portal.example/oauth-client.json', 'abc123']))).toEqual({
      appScopeId: APP_A,
      clientIds: ['abc123', 'https://portal.example/oauth-client.json'],
    });
    expect(parseOutsideClientsEntry(key, '')).toEqual({ appScopeId: APP_A, clientIds: [] });
  });

  it.each([
    ['not a scope id', `${OUTSIDE_CLIENTS_CONFIG_PREFIX}desk`, '[]'],
    ['not an array', key, '{"a":1}'],
    ['not a string', key, '[1]'],
    ['an empty id', key, '[""]'],
    ['an id with whitespace', key, '["a b"]'],
    ['a CIMD address over http', key, '["http://portal.example/oauth-client.json"]'],
    ['too many', key, JSON.stringify(Array.from({ length: 65 }, (_, i) => `c${i}`))],
  ])('refuses %s', (_name, k, value) => {
    expect(() => parseOutsideClientsEntry(k, value)).toThrow();
  });

  it('reads a stored value that does not parse as a list of nobody', () => {
    sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', `cfg:${key}`, 'not json');
    expect(outsideApiGateOf(sql)(API_A)).toEqual({ gated: true, listed: [] });
  });

  it('never admits a grant with no person behind it, listed or not', () => {
    list(APP_A, ['machine']);
    const gate = outsideApiGateOf(sql);
    expect(apiResourceRefusal(gate, { clientId: 'machine', resources: [API_A], forPerson: false })).toBe(API_A);
    expect(apiResourceRefusal(gate, { clientId: 'machine', resources: [API_A], forPerson: true })).toBeUndefined();
  });
});
