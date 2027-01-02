import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_REFRESH_KEY,
  connectorOAuthAccessDue,
  connectorOAuthApprovalProblem,
  connectorOAuthAuthorizeUrl,
  connectorOAuthSecretOf,
  connectorOAuthTokenRequest,
  credentialForCode,
  pkceChallenge,
  pkceVerifier,
  readConnectorOAuthTokenAnswer,
  connectorOAuthClients,
  verticalConnectorDeclaration,
  type ConnectorOAuth,
} from '../src/index.js';

/** #4806: the consent round and refresh the platform runs for an app-defined connector. */
const OAUTH: ConnectorOAuth = {
  authorizeUrl: 'https://github.example/login/oauth/authorize',
  tokenUrl: 'https://github.example/login/oauth/access_token',
  scopes: ['repo', 'read:user'],
  accessField: 'accessToken',
};

const declaration = (over: Record<string, unknown> = {}) => ({
  provider: 'acme.hub',
  label: 'Hub',
  description: '',
  fields: [{ key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: ['api.github.example'] }, injectAs: { as: 'bearer' } }],
  grants: [],
  events: [],
  sweeps: false,
  binds: false,
  dispatches: false,
  credential: 'injected',
  oauth: OAUTH,
  ...over,
});

describe('the oauth declaration', () => {
  it('admits a connector that holds no credential and injects its access token', () => {
    expect(verticalConnectorDeclaration.safeParse(declaration()).success).toBe(true);
  });

  it.each([
    ['holds its credential', { credential: undefined }, 'credential'],
    ['names a field that does not exist', { oauth: { ...OAUTH, accessField: 'token' } }, 'accessField'],
    ['names an access field the platform does not inject', { credential: undefined, fields: [{ key: 'accessToken', label: 'A', secret: true, sentTo: { hosts: ['api.github.example'] } }] }, 'accessField'],
    ['asks a person to type another field', { fields: [...declaration().fields, { key: 'org', label: 'Org', secret: false }] }, 'optional'],
    ['also asks for a session key', { sessionKey: true }, 'sessionKey'],
    ['sends a person to plain http', { oauth: { ...OAUTH, authorizeUrl: 'http://github.example/authorize' } }, 'authorizeUrl'],
    ['sets a parameter the platform sets', { oauth: { ...OAUTH, authorizeParams: { redirect_uri: 'https://evil.example' } } }, 'authorizeParams'],
  ])('refuses one that %s', (_why, over, path) => {
    const parsed = verticalConnectorDeclaration.safeParse(declaration(over));
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.some((i) => i.path.includes(path))).toBe(true);
  });
});

/** #5269: a provider whose app is both signed into and calls back (a code host's app, a chat app). */
describe('an oauth declaration with a webhook', () => {
  const SIGNING = { key: 'signingSecret', label: 'Webhook secret', secret: true, sentTo: { hosts: [] } };
  const both = (signing: Record<string, unknown> = {}, extra: Record<string, unknown>[] = []) =>
    declaration({ fields: [...declaration().fields, { ...SIGNING, ...signing }, ...extra], webhook: { scheme: 'github', secretField: 'signingSecret' } });
  const messages = (d: unknown) => {
    const r = verticalConnectorDeclaration.safeParse(d);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  it('admits the signing secret as the one required field the consent round does not fill', () => {
    expect(messages(both())).toEqual([]);
  });

  it.each([
    ['another required field', {}, [{ key: 'org', label: 'Org', secret: false }], /'org' is not filled by the consent round/],
    ['an optional signing secret', { optional: true }, [], /cannot be optional/],
    ['an injected signing secret', { sentTo: { hosts: ['api.github.example'] }, injectAs: { as: 'bearer' } }, [], /sent nowhere/],
    ['a signing secret sent somewhere', { sentTo: { hosts: ['api.github.example'] } }, [], /sent nowhere/],
  ])('refuses %s, naming the reason', (_why, signing, extra, message) => {
    expect(messages(both(signing, extra)).join(' | ')).toMatch(message);
  });
});

describe('PKCE', () => {
  it('derives the S256 challenge of RFC 7636 appendix B', async () => {
    expect(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(pkceVerifier()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('the round and its token requests', () => {
  it('sends the person to the declared page with the exact redirect, the state and an S256 challenge', () => {
    const url = new URL(
      connectorOAuthAuthorizeUrl({ ...OAUTH, scopeParam: 'user_scope', scopeDelimiter: ',', authorizeParams: { prompt: 'consent' } }, {
        clientId: 'cid',
        redirectUri: 'https://cp.example/connect-oauth/callback',
        state: 'signed-state',
        challenge: 'ch',
      }),
    );
    expect(url.origin + url.pathname).toBe(OAUTH.authorizeUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      prompt: 'consent',
      response_type: 'code',
      client_id: 'cid',
      redirect_uri: 'https://cp.example/connect-oauth/callback',
      user_scope: 'repo,read:user',
      state: 'signed-state',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
    });
  });

  it('authenticates the client with Basic when declared, and never follows a redirect', async () => {
    const req = connectorOAuthTokenRequest({ ...OAUTH, clientAuth: 'basic' }, { clientId: 'cid', clientSecret: 'cs' }, { grant_type: 'refresh_token', refresh_token: 'rt' });
    expect(req.url).toBe(OAUTH.tokenUrl);
    expect(req.redirect).toBe('manual');
    expect(req.headers.get('authorization')).toBe(`Basic ${btoa('cid:cs')}`);
    expect(Object.fromEntries(new URLSearchParams(await req.text()))).toEqual({ grant_type: 'refresh_token', refresh_token: 'rt' });
  });

  it('holds an approval to the hosts the declaration names', () => {
    expect(connectorOAuthApprovalProblem(OAUTH, { authorizeHost: 'github.example', tokenHost: 'github.example' })).toBeNull();
    expect(connectorOAuthApprovalProblem(OAUTH, { authorizeHost: 'github.example', tokenHost: 'other.example' })).toMatch(/token endpoint is on github.example/);
  });
});

describe('a token answer', () => {
  const NOW = Date.parse('2026-12-24T10:00:00.000Z');

  it('stores the refresh token and expiry under keys no hook is ever handed', async () => {
    const answer = await readConnectorOAuthTokenAnswer(OAUTH, Response.json({ access_token: 'at', refresh_token: 'rt', expires_in: 28800, refresh_token_expires_in: '15897600' }), NOW);
    expect(answer).toMatchObject({ ok: true, accessExpiresAt: '2026-12-24T18:00:00.000Z', refreshExpiresAt: '2027-06-26T10:00:00.000Z' });
    const secret = connectorOAuthSecretOf(OAUTH, answer as Extract<typeof answer, { ok: true }>);
    expect(secret).toEqual({ accessToken: 'at', [CONNECTOR_OAUTH_REFRESH_KEY]: 'rt', [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: '2026-12-24T18:00:00.000Z' });
    // What a call hands the connector's code: nothing, since the access token is injected and the rest is undeclared.
    expect(credentialForCode(verticalConnectorDeclaration.parse(declaration()), secret)).toEqual({});
    expect(connectorOAuthAccessDue(secret, Date.parse('2026-12-24T17:59:30.000Z'))).toBe(true);
    expect(connectorOAuthAccessDue(secret, Date.parse('2026-12-24T17:00:00.000Z'))).toBe(false);
  });

  it('reads the token object at the declared path, and a 200 carrying an error as the error', async () => {
    const nested = await readConnectorOAuthTokenAnswer({ tokenPath: ['authed_user'] }, Response.json({ ok: true, access_token: 'bot', authed_user: { access_token: 'user', refresh_token: 'r' } }), NOW);
    expect(nested).toMatchObject({ ok: true, accessToken: 'user', refreshToken: 'r' });
    expect(await readConnectorOAuthTokenAnswer(OAUTH, Response.json({ error: 'bad_refresh_token', error_description: 'gone' }), NOW)).toEqual({ ok: false, error: 'bad_refresh_token', lapsed: true });
    expect(await readConnectorOAuthTokenAnswer(OAUTH, Response.json({ error: 'invalid_client' }, { status: 401 }), NOW)).toEqual({ ok: false, error: 'invalid_client', lapsed: false });
    // Only the exact code lapses a grant: one that reads as it only once cleaned does not.
    expect(await readConnectorOAuthTokenAnswer(OAUTH, Response.json({ error: 'invalid_grant!' }), NOW)).toEqual({ ok: false, error: 'invalid_grant', lapsed: false });
    expect(await readConnectorOAuthTokenAnswer(OAUTH, new Response('access_token=f&scope=repo', { headers: { 'content-type': 'application/x-www-form-urlencoded' } }), NOW)).toMatchObject({ ok: true, accessToken: 'f', scopes: ['repo'] });
  });
});

describe('connectorOAuthClients', () => {
  it('keys a client by the app, bare or with its team prefix, and the provider', () => {
    const client = { clientId: 'c', clientSecret: 's', authorizeHost: 'box.example', tokenHost: 'box.example' };
    for (const key of ['docs/acme.hub', 'team/docs/acme.hub']) expect(connectorOAuthClients.safeParse({ [key]: client }).success).toBe(true);
    for (const key of ['acme.hub', 'docs/hub', 'a/b/c/acme.hub', 'Docs/acme.hub']) expect(connectorOAuthClients.safeParse({ [key]: client }).success).toBe(false);
  });
});
