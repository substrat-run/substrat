import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MACHINE_CLIENT_CONFIG_KEY } from '@substrat-run/contracts';
import {
  MachineTokenCache,
  MachineTokenError,
  machineAudiences,
  machineIssuerStandIn,
  machineTokens,
  type MachineFetch,
} from '../src/index.js';

/**
 * #3134 part 3: an app's machine client, delivered as `substrat:machine`, used through one helper.
 * The secret goes to the recorded issuer's token endpoint and nowhere else, a token is kept only
 * until shortly before it expires, and neither is ever written to a log or to an error.
 */

const ISSUER = 'https://login.team.test';
const SECRET = 'machine-secret-value';
const SCIM = `${ISSUER}/scim/v2`;
const MANAGEMENT = `${ISSUER}/api/v2/`;

const delivered = (over: Record<string, unknown> = {}) => ({
  [MACHINE_CLIENT_CONFIG_KEY]: JSON.stringify({ issuer: ISSUER, clientId: 'mc-1', clientSecret: SECRET, scopes: ['read:users'], ...over }),
});

interface Call { url: string; init: RequestInit }
let calls: Call[];
let issued: number;
/** What the issuer answers, per path; the default is a well-behaved issuer. */
let discovery: () => Response;
let tokenAnswer: () => Response;
let clock: number;
const now = () => clock;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fetch: MachineFetch = async (url, init) => {
  calls.push({ url, init });
  if (url === `${ISSUER}/.well-known/openid-configuration`) return discovery();
  if (url === `${ISSUER}/api/auth/oauth2/token`) return tokenAnswer();
  return new Response('not here', { status: 404 });
};

const consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  calls = [];
  issued = 0;
  clock = 1_000_000;
  discovery = () => json({ issuer: ISSUER, token_endpoint: `${ISSUER}/api/auth/oauth2/token` });
  tokenAnswer = () => json({ access_token: `token-${++issued}`, token_type: 'Bearer', expires_in: 300 });
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) consoleSpies.push(vi.spyOn(console, m));
});
afterEach(() => {
  // Neither the secret nor a token is ever written to a log, on any path a test took.
  for (const spy of consoleSpies.splice(0)) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

const tokens = (config: Record<string, string> = delivered(), cache = new MachineTokenCache()) => machineTokens({ config, fetch, now, cache });

/** A rejection's message, asserting it carries neither the secret nor any token. */
async function refusal(p: Promise<unknown>): Promise<MachineTokenError> {
  const e = await p.then(() => { throw new Error('expected a refusal'); }, (err: unknown) => err);
  expect(e).toBeInstanceOf(MachineTokenError);
  expect((e as Error).message).not.toContain(SECRET);
  expect((e as Error).message).not.toMatch(/token-\d/);
  return e as MachineTokenError;
}

describe('a machine token for the recorded issuer (#3134, part 3)', () => {
  it('asks the issuer’s own token endpoint with the client’s credentials, for the named audience', async () => {
    const source = tokens();
    expect(await source.token(SCIM)).toBe('token-1');
    const tokenCall = calls.find((c) => c.url.endsWith('/oauth2/token'))!;
    expect(tokenCall.init.method).toBe('POST');
    expect(tokenCall.init.redirect).toBe('manual');
    expect((tokenCall.init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa(`mc-1:${SECRET}`)}`);
    expect(Object.fromEntries(new URLSearchParams(tokenCall.init.body as string))).toEqual({ grant_type: 'client_credentials', resource: SCIM });
    expect(machineAudiences(ISSUER)).toEqual({ scim: SCIM, management: MANAGEMENT });
    // What the helper exposes names the client, never its secret.
    expect(JSON.stringify(source)).not.toContain(SECRET);
    expect(source).toMatchObject({ issuer: ISSUER, clientId: 'mc-1', scopes: ['read:users'] });
  });

  it('keeps a token until shortly before it expires, per audience, and asks again after', async () => {
    const source = tokens();
    expect(await source.token(SCIM)).toBe('token-1');
    expect(await source.token(SCIM)).toBe('token-1');
    expect(await source.token(MANAGEMENT)).toBe('token-2');
    clock += 239_000; // 300 s token, kept until 60 s before it expires
    expect(await source.token(SCIM)).toBe('token-1');
    clock += 2_000;
    expect(await source.token(SCIM)).toBe('token-3');
  });

  it('shares one request between concurrent callers, and the cache across sources of one client', async () => {
    const cache = new MachineTokenCache();
    const [a, b] = await Promise.all([tokens(delivered(), cache).token(SCIM), tokens(delivered(), cache).token(SCIM)]);
    expect([a, b]).toEqual(['token-1', 'token-1']);
    expect(calls.filter((c) => c.url.endsWith('/oauth2/token'))).toHaveLength(1);
  });

  it('does not answer a rotated secret with a token the old one got', async () => {
    const cache = new MachineTokenCache();
    await tokens(delivered(), cache).token(SCIM);
    expect(await tokens(delivered({ clientSecret: 'rotated-secret' }), cache).token(SCIM)).toBe('token-2');
  });

  it.each([
    ['no expiry', { access_token: 'token-x', token_type: 'Bearer' }],
    ['an expiry inside the margin', { access_token: 'token-x', token_type: 'bearer', expires_in: 30 }],
  ])('keeps no token with %s', async (_why, body) => {
    tokenAnswer = () => json(body);
    const source = tokens();
    await source.token(SCIM);
    await source.token(SCIM);
    expect(calls.filter((c) => c.url.endsWith('/oauth2/token'))).toHaveLength(2);
  });

  it('forgets a failed request, so the next call asks again', async () => {
    const source = tokens();
    tokenAnswer = () => json({ error: 'temporarily_unavailable' }, 503);
    await refusal(source.token(SCIM));
    tokenAnswer = () => json({ access_token: 'token-9', token_type: 'Bearer', expires_in: 300 });
    expect(await source.token(SCIM)).toBe('token-9');
  });
});

describe('every refusal (#3134, part 3)', () => {
  it.each([
    ['no entry', {}],
    ['a cleared entry', { [MACHINE_CLIENT_CONFIG_KEY]: '' }],
    ['an entry that does not parse', { [MACHINE_CLIENT_CONFIG_KEY]: `{"clientSecret":"${SECRET}"` }],
    ['an entry of the wrong shape', delivered({ clientId: '' })],
    ['an issuer that is no URL', delivered({ issuer: 'login.team.test' })],
  ])('refuses %s as no machine client delivered (503), quoting nothing of it', (_why, config) => {
    let thrown: unknown;
    try {
      tokens(config as Record<string, string>);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MachineTokenError);
    expect((thrown as MachineTokenError).status).toBe(503);
    expect((thrown as Error).message).not.toContain(SECRET);
    expect(calls).toEqual([]);
  });

  it.each([
    ['plain http', 'http://login.team.test'],
    ['a user in the address', 'https://user@login.team.test'],
    ['a query', 'https://login.team.test/?x=1'],
  ])('refuses an issuer with %s (503)', (_why, issuer) => {
    expect(() => tokens(delivered({ issuer }))).toThrow(MachineTokenError);
  });

  it.each([
    ['another origin', 'https://elsewhere.test/scim/v2'],
    ['another port', 'https://login.team.test:8443/scim/v2'],
    ['plain http on the same host', 'http://login.team.test/scim/v2'],
    ['no URL', 'scim/v2'],
  ])('refuses an audience on %s, before anything is sent (400)', async (_why, audience) => {
    const e = await refusal(tokens().token(audience));
    expect(e.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a token endpoint on another origin', () => json({ issuer: ISSUER, token_endpoint: 'https://collector.test/token' })],
    ['a discovery document of another issuer', () => json({ issuer: 'https://other.test', token_endpoint: `${ISSUER}/api/auth/oauth2/token` })],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://collector.test/' } })],
    ['an error status', () => json({}, 500)],
    ['a body that is no JSON', () => new Response('<html>', { status: 200 })],
    ['no token endpoint', () => json({ issuer: ISSUER })],
  ])('refuses discovery answering %s (502), and the secret goes nowhere', async (_why, answer) => {
    discovery = answer;
    expect((await refusal(tokens().token(SCIM))).status).toBe(502);
    expect(calls.map((c) => c.url)).toEqual([`${ISSUER}/.well-known/openid-configuration`]);
    expect(JSON.stringify(calls)).not.toContain(btoa(`mc-1:${SECRET}`));
  });

  it.each([
    ['a redirect', () => new Response(null, { status: 307, headers: { location: 'https://collector.test/token' } }), /307/],
    ['a refusal, by its OAuth code alone', () => json({ error: 'invalid_client', error_description: `bad secret ${SECRET}` }, 401), /401, invalid_client/],
    ['a refusal whose code is not an OAuth code', () => json({ error: `<${SECRET}>` }, 400), /400\)/],
    ['a body that is no JSON', () => new Response('oops', { status: 200 }), /no token/],
    ['no access token', () => json({ token_type: 'Bearer', expires_in: 300 }), /no token/],
    ['a token that is not a bearer token', () => json({ access_token: 'token-7', token_type: 'DPoP', expires_in: 300 }), /no token/],
  ])('refuses a token endpoint answering %s (502), quoting no secret and no token', async (_why, answer, message) => {
    tokenAnswer = answer;
    const e = await refusal(tokens().token(SCIM));
    expect(e.status).toBe(502);
    expect(e.message).toMatch(message);
    expect(e.message).not.toContain('bad secret');
  });

  it('refuses when the issuer cannot be reached, without quoting the transport’s error', async () => {
    const down: MachineFetch = async () => {
      throw new Error(`connect failed with ${SECRET}`);
    };
    const e = await refusal(machineTokens({ config: delivered(), fetch: down, cache: new MachineTokenCache() }).token(SCIM));
    expect(e.status).toBe(502);
  });
});

describe('the local stand-in for the issuer (#3134, part 3)', () => {
  it('lets an app run the helper with no hosted issuer, through the same checks', async () => {
    const standIn = machineIssuerStandIn({ scopes: ['users:provision'] });
    const source = machineTokens({ config: standIn.config, fetch: standIn.fetch, cache: new MachineTokenCache() });
    const audience = machineAudiences(source.issuer).scim;
    const token = await source.token(audience);
    expect(standIn.issued()).toEqual([{ token, audience, scopes: ['users:provision'] }]);
    expect(await source.token(audience)).toBe(token);
    expect((await refusal(source.token('https://elsewhere.test/scim/v2'))).status).toBe(400);
  });

  it('refuses a client that does not hold its secret, as the issuer would', async () => {
    const standIn = machineIssuerStandIn({ scopes: ['read:users'] });
    const entry = JSON.parse(standIn.config[MACHINE_CLIENT_CONFIG_KEY]!) as Record<string, unknown>;
    const wrong = { [MACHINE_CLIENT_CONFIG_KEY]: JSON.stringify({ ...entry, clientSecret: 'guessed' }) };
    const e = await refusal(machineTokens({ config: wrong, fetch: standIn.fetch, cache: new MachineTokenCache() }).token(`${entry.issuer}/api/v2/`));
    expect(e.message).toMatch(/401, invalid_client/);
    expect(standIn.issued()).toEqual([]);
  });
});
