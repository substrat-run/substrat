/**
 * The person exchange (#3360, D-96) follows the issuer's own `MCP_PERSON_EXCHANGE`, on the real
 * worker and the real `AuthServerDO`, in workerd.
 *
 * `token-exchange.test.ts` judges the exchange with the switch handed in as a boolean. What only
 * this file sees is the wire from the setting to that boolean: the platform delivers the setting
 * through `/internal/configure` like every other, the DO reads it back as delivered config, and a
 * token-endpoint POST reaches the exchange through the worker's routing. So the bearer here is a
 * real one, minted by this issuer for a person's MCP client at the acting app's endpoint.
 *
 * The client asks `openid`, as an MCP client does when the app advertises no scopes, so Better Auth
 * mints the bearer with this issuer's userinfo endpoint as a second audience. The exchange sets that
 * one aside; `token-exchange.test.ts` holds that nothing else is.
 */
import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  DELEGATIONS_CONFIG_PREFIX,
  MCP_RESOURCES_CONFIG_PREFIX,
  TOKEN_EXCHANGE_GRANT_TYPE,
  TOKEN_TYPE,
  mcpResourceOf,
  scopeId,
  tenantId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

const installer = ulid();
const t = tenantId.parse(ulid());
const HELP_MCP = mcpResourceOf('https://help.acme.test');
const DESK_MCP = mcpResourceOf('https://desk.acme.test');
const RP_CALLBACK = 'https://help.acme.test/api/auth/callback';
const MCP_CLIENT_REDIRECT = 'https://mcp-client.test/callback';

const platform = (path: string, body: unknown) =>
  SELF.fetch(`https://auth-server.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
    body: JSON.stringify(body),
  });

const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// workerd has `getSetCookie`; the workers-types this project compiles against do not name it.
const cookiesFrom = (res: Response) =>
  (res.headers as unknown as { getSetCookie(): string[] })
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');

const claimsOf = (token: string) =>
  JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;

/**
 * One team auth server with two apps on it: the help desk, which a person reached over MCP, and
 * the desk, which delegates to it on both channels. Then the person, signed in through their MCP
 * client for the help desk's endpoint, as that client would.
 */
async function world() {
  const scope = scopeId.parse(ulid());
  const provisioned = await platform('/internal/provision', {
    tenantId: t,
    scopeId: scope,
    owner: installer, installerSetup: { scopeId: scope, principal: installer, expiresAt: Date.now() + 60_000 },
    slug: 'acme-auth',
    name: 'Acme Auth',
    config: { ADMIN_EMAIL: 'root@acme.test', ADMIN_PASSWORD: 'correct-horse-battery', ALLOW_SIGNUP: 'true' },
  });
  expect(provisioned.status).toBe(201);
  const routed = (path: string, init: RequestInit = {}) =>
    SELF.fetch(`https://auth.acme.test${path}`, {
      ...init,
      redirect: 'manual',
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        'x-substrat-tenant': t,
        'x-substrat-scope': scope,
        'x-substrat-router': env.ROUTER_SECRET,
      },
    });
  const configure = async (entries: { key: string; value: string }[]) =>
    expect((await platform('/internal/configure', { scopeId: scope, entries })).status).toBe(200);
  const register = async (body: Record<string, unknown>) => {
    const res = await routed('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { client_id: string; client_secret?: string };
  };

  const help = await register({ client_name: 'Help', redirect_uris: [RP_CALLBACK], token_endpoint_auth_method: 'client_secret_post' });
  const desk = await register({ client_name: 'Desk', redirect_uris: [RP_CALLBACK], token_endpoint_auth_method: 'client_secret_post' });
  const mcpClient = await register({ client_name: 'Probe MCP Client', redirect_uris: [MCP_CLIENT_REDIRECT], token_endpoint_auth_method: 'none' });
  const helpApp = scopeId.parse(ulid());
  const deskApp = scopeId.parse(ulid());
  await configure([
    {
      key: `substrat:places:${t}`,
      value: JSON.stringify([
        { appScopeId: helpApp, clientId: help.client_id, hostname: 'help.acme.test', name: 'Acme Help' },
        { appScopeId: deskApp, clientId: desk.client_id, hostname: 'desk.acme.test', name: 'Acme Desk' },
      ]),
    },
    { key: `${MCP_RESOURCES_CONFIG_PREFIX}${helpApp}`, value: JSON.stringify([HELP_MCP]) },
    { key: `${MCP_RESOURCES_CONFIG_PREFIX}${deskApp}`, value: JSON.stringify([DESK_MCP]) },
    { key: `${DELEGATIONS_CONFIG_PREFIX}${deskApp}`, value: JSON.stringify([{ actor: helpApp, permissions: ['tickets.read'], channels: ['mcp', 'peer'] }]) },
  ]);

  const signUp = await routed('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `ann-${ulid()}@acme.test`, password: 'correct-horse-battery', name: 'Ann' }),
  });
  expect(signUp.status).toBe(200);
  const ann = { sub: ((await signUp.json()) as { user: { id: string } }).user.id, cookie: cookiesFrom(signUp) };

  // The person's MCP client signs them in for the help desk's endpoint: authorize, consent, code.
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer as ArrayBuffer);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const authorize = await routed(
    `/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: mcpClient.client_id,
      redirect_uri: MCP_CLIENT_REDIRECT,
      scope: 'openid',
      state: 'st',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: HELP_MCP,
    })}`,
    { headers: { 'sec-fetch-mode': 'navigate', cookie: ann.cookie } },
  );
  const location = authorize.headers.get('location') ?? '';
  expect(location.startsWith('/consent?')).toBe(true);
  const consent = await routed('/api/auth/oauth2/consent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-mode': 'cors', origin: 'https://auth.acme.test', cookie: ann.cookie },
    body: JSON.stringify({ accept: true, oauth_query: location.slice('/consent?'.length) }),
  });
  expect(consent.status).toBe(200);
  const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get('code') ?? '';
  const token = await routed('/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: MCP_CLIENT_REDIRECT,
      code_verifier: verifier,
      client_id: mcpClient.client_id,
      resource: HELP_MCP,
    }).toString(),
  });
  expect(token.status).toBe(200);
  const bearer = ((await token.json()) as { access_token: string }).access_token;
  expect(claimsOf(bearer)).toMatchObject({ sub: ann.sub, aud: [HELP_MCP, 'https://auth.acme.test/api/auth/oauth2/userinfo'] });

  /** The help desk trades the person's bearer for a token to the desk's MCP endpoint. */
  const exchange = async () => {
    const res = await routed('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
        client_id: help.client_id,
        client_secret: help.client_secret ?? '',
        subject_token: bearer,
        subject_token_type: TOKEN_TYPE.accessToken,
        requested_token_type: TOKEN_TYPE.accessToken,
        resource: DESK_MCP,
      }).toString(),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  return { ann, help, mcpClient, helpApp, deskApp, configure, exchange };
}

describe("the person exchange follows the issuer's delivered MCP_PERSON_EXCHANGE (#3360)", () => {
  it('refuses while the setting is unset, issues for an openid bearer once it is delivered on, and refuses again once it is delivered off', async () => {
    const w = await world();

    const unset = await w.exchange();
    expect(unset).toMatchObject({ status: 400, body: { error: 'invalid_request' } });

    await w.configure([{ key: 'MCP_PERSON_EXCHANGE', value: 'on' }]);
    const on = await w.exchange();
    expect(on.status).toBe(200);
    const minted = claimsOf(on.body['access_token'] as string);
    expect(minted).toMatchObject({
      sub: w.ann.sub,
      aud: DESK_MCP,
      act: { sub: w.help.client_id },
      substrat_delegation: { stage: 'person', host: w.deskApp, actor: w.helpApp, client: w.mcpClient.client_id },
    });
    expect((minted['exp'] as number) - (minted['iat'] as number)).toBeLessThanOrEqual(300);

    await w.configure([{ key: 'MCP_PERSON_EXCHANGE', value: 'off' }]);
    expect(await w.exchange()).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  });
});
