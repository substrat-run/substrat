import { describe, expect, it } from 'vitest';
import { resolveScopedEnvSpec, signInSetupOf, type EnvVarSpec } from '@substrat-run/contracts';
import { issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import {
  AUTH_CONFIG_KEY,
  AuthConfigError,
  authorizationServersOf,
  instanceAuthFor,
  parseAuthChoice,
  selectAuthProvider,
} from '../src/instance-auth.js';

/** The auth half of a vertical's declared env — the shape all four demos share. */
const ENV_SPEC: EnvVarSpec[] = [
  { key: 'AUTH_PROVIDER', label: 'Auth provider', description: 'Which auth the app runs', default: 'oidc', required: false, secret: false },
  { key: 'OIDC_ISSUER', label: 'OIDC issuer', description: 'The issuer bearer tokens are verified against', required: false, secret: false },
  { key: 'OIDC_AUDIENCE', label: 'OIDC audience', description: 'Expected `aud` claim', required: false, secret: false },
];

/** A stand-in for the tenant's identity DO: one delivered map, one session secret. */
const directoryOf = (config: Record<string, string>) => ({
  authWiring: async () => ({ config, sessionSecret: 'a-session-secret' }),
});

const call = (config: Record<string, string>, env: Record<string, unknown> = {}) =>
  instanceAuthFor({ directory: directoryOf(config), scopeId: 'scope-1', envSpec: ENV_SPEC, env });

describe('instanceAuthFor', () => {
  it('resolves declared settings delivered > binding > manifest default', async () => {
    // The bug this replaces (#374/#972): a spec `default` rides as a worker binding shared
    // by every install of one serving script, so reading `env` alone hands every tenant the
    // same issuer no matter what any of them saved.
    const { settings } = await call(
      { OIDC_ISSUER: 'https://saved-per-install.example' },
      { OIDC_ISSUER: 'https://the-shared-binding.example', OIDC_AUDIENCE: 'https://api.example' },
    );
    expect(settings.OIDC_ISSUER).toBe('https://saved-per-install.example');
    expect(settings.OIDC_AUDIENCE).toBe('https://api.example'); // the binding, nothing delivered
    expect(settings.AUTH_PROVIDER).toBe('oidc'); // the manifest default, nothing overriding
  });

  it('builds the relying-party provider from a delivered substrat:auth', async () => {
    const instance = await call({
      [AUTH_CONFIG_KEY]: JSON.stringify({
        mode: 'oidc',
        issuer: 'https://issuer.example',
        clientId: 'client-1',
        clientSecret: 'shh',
      }),
    });
    expect(instance.identity?.issuer).toBe('https://issuer.example');
    expect(instance.sessionSecret).toBe('a-session-secret');
    const provider = instance.provider();
    expect(typeof provider.resolve).toBe('function');
    expect(typeof provider.handle).toBe('function');
  });

  it('passes configured platform zones to the cookie boundary', async () => {
    const instance = await call({
      [AUTH_CONFIG_KEY]: JSON.stringify({
        mode: 'oidc', issuer: 'https://issuer.example', clientId: 'client-1',
        cookieDomain: 'global.example.net',
      }),
    }, { PLATFORM_BASE_DOMAINS: 'example.net' });
    const response = await instance.provider().handle(
      new Request('https://desk.global.example.net/api/auth/logout'),
    );
    const cookies = (response.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    expect(cookies.find((cookie) => cookie.startsWith('sb_session=') &&
      cookie.includes('Domain=global.example.net'))).toContain('Max-Age=0');
  });

  it('answers 503 for a delivered plaintext issuer, and never falls through to the default provider', async () => {
    const delivered = (issuer: string) =>
      call({ [AUTH_CONFIG_KEY]: JSON.stringify({ mode: 'oidc', issuer, clientId: 'c', clientSecret: 's' }) }, { OIDC_ISSUER: 'https://default.example' });
    const plain = await delivered('http://auth.example.com');
    expect(() => plain.provider()).toThrow(AuthConfigError);
    expect(() => plain.provider()).toThrow(/https/);
    // Its twins build a provider: https, and a loopback dev issuer.
    expect(typeof (await delivered('https://auth.example.com')).provider().resolve).toBe('function');
    expect(typeof (await delivered('http://localhost:8879')).provider().resolve).toBe('function');
  });

  it('refuses a half-delivered choice with a 503, not a crash', async () => {
    const instance = await call({
      [AUTH_CONFIG_KEY]: JSON.stringify({ mode: 'oidc', issuer: 'https://issuer.example' }),
    });
    expect(() => instance.provider()).toThrowError(
      expect.objectContaining({ status: 503, name: 'AuthConfigError' }),
    );
  });

  it('falls back to the deployment default when nothing is delivered', async () => {
    const instance = await call({}, { AUTH_PROVIDER: 'oidc', OIDC_ISSUER: 'https://fixed.example' });
    expect(instance.identity).toBeNull();
    expect(typeof instance.provider().resolve).toBe('function');
  });

  /**
   * `oidc` with no issuer, told apart by who said `oidc` (#3462). The manifest default, bound
   * as-is on a hosted deploy, is an install nobody configured: the 503 an unconfigured instance
   * answers. Chosen for the instance, it is an operator's half-finished deployment: still a 500.
   */
  it.each<[string, Record<string, string>, Record<string, unknown>, EnvVarSpec[], 500 | 503]>([
    ['the manifest default, bound as-is (the reported installs)', {}, { AUTH_PROVIDER: 'oidc' }, ENV_SPEC, 503],
    ['the manifest default, with no binding', {}, {}, ENV_SPEC, 503],
    ['chosen in Settings → Environment', { AUTH_PROVIDER: 'oidc' }, {}, ENV_SPEC, 500],
    [
      'a binding the vertical does not default to',
      {},
      { AUTH_PROVIDER: 'oidc' },
      ENV_SPEC.map((s) => (s.key === 'AUTH_PROVIDER' ? { ...s, default: 'none' } : s)),
      500,
    ],
  ])('fails closed on AUTH_PROVIDER=oidc with no issuer: %s', async (_why, delivered, env, envSpec, status) => {
    const instance = await instanceAuthFor({ directory: directoryOf(delivered), scopeId: 'scope-1', envSpec, env });
    expect(() => instance.provider()).toThrowError(expect.objectContaining({ name: 'AuthConfigError', status }));
  });

  it('keeps the 500 for a direct caller that does not say the provider was defaulted', () => {
    const settings = { AUTH_PROVIDER: 'oidc', OIDC_ISSUER: undefined };
    expect(() => selectAuthProvider({ identity: null, settings, sessionSecret: 's' })).toThrowError(
      expect.objectContaining({ status: 500 }),
    );
  });

  it('is unconfigured — 503 — when there is neither a choice nor a deployment issuer', async () => {
    const instance = await call({}, { AUTH_PROVIDER: 'none' });
    expect(() => instance.provider()).toThrowError(expect.objectContaining({ status: 503 }));
  });

  it('reading settings never fails because auth is unconfigured', async () => {
    // A route that only wants a declared setting must not 503 because nobody has picked an
    // identity provider yet — which is why `provider` is a function and not a field.
    const instance = await call({ OIDC_AUDIENCE: 'https://api.example' }, { AUTH_PROVIDER: 'none' });
    expect(instance.settings.OIDC_AUDIENCE).toBe('https://api.example');
  });
});

describe('parseAuthChoice', () => {
  it('reads anything unusable as "nothing delivered" rather than throwing', () => {
    // Lenient on purpose: a bad delivery falls back to the deployment default instead of
    // locking an instance out of its own login.
    expect(parseAuthChoice(undefined)).toBeNull();
    expect(parseAuthChoice('{not json')).toBeNull();
    expect(parseAuthChoice(JSON.stringify({ mode: 'builtin' }))).toBeNull();
    expect(parseAuthChoice(JSON.stringify({ mode: 'oidc', issuer: 'not-a-url' }))).toBeNull();
  });

  it('keeps a plaintext issuer as the delivered choice — refusing it is the provider\'s job, not a fall-through', () => {
    // Read as "nothing delivered" it would quietly become the deployment's default identity
    // provider; kept, it reaches `selectAuthProvider`, which fails it loudly (below).
    const raw = JSON.stringify({ mode: 'oidc', issuer: 'http://auth.example.com', clientId: 'c', clientSecret: 's' });
    expect(parseAuthChoice(raw)).toMatchObject({ issuer: 'http://auth.example.com' });
  });
});

/**
 * `authorizationServersOf` names the issuer this instance's configuration selected —
 * the `authorization_servers` an MCP endpoint publishes (RFC 9728).
 *
 * It restates `selectAuthProvider`'s precedence, so these cases exist to stop the two
 * from drifting: for every configuration that yields a provider, discovery must name an
 * issuer, and it must be the one that provider verifies against.
 */
describe('authorizationServersOf', () => {
  const settingsOf = (o: Record<string, string | undefined> = {}) => ({ AUTH_PROVIDER: undefined, OIDC_ISSUER: undefined, ...o });

  it('prefers a delivered choice over the deployment default, as provider selection does', () => {
    const opts = {
      identity: { mode: 'oidc' as const, issuer: 'https://delivered.example', clientId: 'c' },
      settings: settingsOf({ AUTH_PROVIDER: 'oidc', OIDC_ISSUER: 'https://deployment.example' }),
    };
    expect(authorizationServersOf(opts)).toEqual(['https://delivered.example']);
    // The provider agrees, which is the point of asserting both here.
    expect(() => selectAuthProvider({ ...opts, sessionSecret: 's' })).not.toThrow();
  });

  it('falls back to the deployment default', () => {
    expect(
      authorizationServersOf({ identity: null, settings: settingsOf({ AUTH_PROVIDER: 'oidc', OIDC_ISSUER: 'https://fixed.example' }) }),
    ).toEqual(['https://fixed.example']);
  });

  /**
   * DESCRIBES rather than refuses. `selectAuthProvider` throws here because a request
   * cannot proceed without a provider; metadata is a description, and an instance with
   * no login truthfully has no authorization server to name.
   */
  it('names no issuer that provider selection refuses (plaintext, or not an identifier), on either path', () => {
    for (const bad of ['http://auth.example.com', 'https://auth.example.com?x=1', 'https://u:p@auth.example.com']) {
      const delivered = { identity: { mode: 'oidc' as const, issuer: bad, clientId: 'c' }, settings: settingsOf() };
      expect(authorizationServersOf(delivered), bad).toEqual([]);
      expect(() => selectAuthProvider({ ...delivered, sessionSecret: 's' }), bad).toThrow(AuthConfigError);
      const fallback = { identity: null, settings: settingsOf({ AUTH_PROVIDER: 'oidc', OIDC_ISSUER: bad }) };
      expect(authorizationServersOf(fallback), bad).toEqual([]);
      expect(() => selectAuthProvider({ ...fallback, sessionSecret: 's' }), bad).toThrow(AuthConfigError);
    }
    // Twins, agreeing: https and a loopback dev issuer are named AND build a provider.
    for (const ok of ['https://auth.example.com', 'http://localhost:8879']) {
      const delivered = { identity: { mode: 'oidc' as const, issuer: ok, clientId: 'c' }, settings: settingsOf() };
      expect(authorizationServersOf(delivered)).toEqual([ok]);
      expect(() => selectAuthProvider({ ...delivered, sessionSecret: 's' })).not.toThrow();
    }
  });

  it('answers empty — never throws — where provider selection refuses', () => {
    const unconfigured = { identity: null, settings: settingsOf() };
    expect(authorizationServersOf(unconfigured)).toEqual([]);
    expect(() => selectAuthProvider({ ...unconfigured, sessionSecret: 's' })).toThrow(AuthConfigError);

    const halfConfigured = { identity: { mode: 'oidc' as const, clientId: 'c' }, settings: settingsOf() };
    expect(authorizationServersOf(halfConfigured)).toEqual([]);
    expect(() => selectAuthProvider({ ...halfConfigured, sessionSecret: 's' })).toThrow(AuthConfigError);
  });
});

/**
 * `signInSetupOf` (contracts) is how the dashboard tells an app with no sign-in from a healthy
 * one (#3462), and it restates this package's precedence without importing it. Each row is one
 * install's delivered config; the dashboard's verdict must be `unconfigured` exactly where the
 * running app could select no provider.
 */
describe('signInSetupOf agrees with selectAuthProvider', () => {
  const choice = JSON.stringify({ mode: 'oidc', issuer: 'https://auth.example.com', clientId: 'c' });
  const rows: Array<[string, Record<string, string>]> = [
    ['nothing delivered — the manifest default `oidc` with no issuer (the reported installs)', {}],
    ['an issuer chosen in Settings → Identity', { [AUTH_CONFIG_KEY]: choice }],
    ['an issuer set in Settings → Environment', { OIDC_ISSUER: 'https://auth.example.com' }],
    ['the provider switched off', { AUTH_PROVIDER: 'none', OIDC_ISSUER: 'https://auth.example.com' }],
    ['a choice with no client', { [AUTH_CONFIG_KEY]: JSON.stringify({ mode: 'oidc', issuer: 'https://auth.example.com' }) }],
    // The issuer rule is the app's own (`issuerRefusal`), handed to the judgement by its caller.
    ['an Identity issuer the app refuses (plain http)', { [AUTH_CONFIG_KEY]: JSON.stringify({ mode: 'oidc', issuer: 'http://auth.example.com', clientId: 'c' }) }],
    ['an Environment issuer the app refuses (plain http)', { OIDC_ISSUER: 'http://auth.example.com' }],
    ['a loopback dev issuer, which the app accepts', { OIDC_ISSUER: 'http://localhost:8879' }],
  ];
  it.each(rows)('%s', (_why, delivered) => {
    const identity = parseAuthChoice(delivered[AUTH_CONFIG_KEY]);
    const settings = resolveScopedEnvSpec(ENV_SPEC, {}, delivered).values;
    let selects = true;
    try {
      selectAuthProvider({ identity, settings, sessionSecret: 's' });
    } catch (err) {
      expect(err).toBeInstanceOf(AuthConfigError);
      selects = false;
    }
    expect(signInSetupOf({ envSpec: ENV_SPEC, delivered, identity, issuerRefusal }).state).toBe(selects ? 'configured' : 'unconfigured');
  });

  it('judges nothing for a vertical whose sign-in is not this package\'s', () => {
    const own = ENV_SPEC.filter((s) => s.key !== 'AUTH_PROVIDER');
    expect(signInSetupOf({ envSpec: own, delivered: {}, identity: null })).toEqual({ state: 'not-applicable' });
  });
});
