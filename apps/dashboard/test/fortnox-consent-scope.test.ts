import { describe, expect, it, vi } from 'vitest';
import { signConnectState } from '@substrat-run/control-plane-api';

/**
 * The scopes the dashboard's Fortnox Connect asks for at the consent screen (#2265). The
 * connector never chooses them — its caller passes them in — so the only place a dropped
 * scope shows is the redirect the landing builds. Fortnox grants exactly what is asked for
 * and cannot widen it later, so this reads the redirect's own `scope` parameter.
 */

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    registerModule() {}
    registerExecutor() {}
  },
}));
vi.mock('@substrat-run/oidc-rp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@substrat-run/oidc-rp')>()),
  mountOidcRoutes: () => undefined,
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const PLATFORM_SECRET = 'platform-secret-value-32-bytes-min';
const CONNECT_STATE_KEY = 'connect-state-key-of-its-own-32-chars';
const base = {
  SESSION_SECRET: 'dashboard-session-secret-32-bytes',
  PLATFORM_SECRET,
  CONNECT_STATE_KEY,
  FORTNOX_CLIENT_ID: 'client-id',
  FORTNOX_CLIENT_SECRET: 'client-secret',
};

/** An in-session platform round: signed, no row behind it, so the landing asks nothing else. */
const roundToken = (connectStateKey = CONNECT_STATE_KEY) =>
  signConnectState({ connectStateKey }, {
    tenantId: '01J000000000000000000TEN',
    scopeId: '01J00000000000000000APP',
    vertical: 'bureau-books',
    provider: 'fortnox',
    principal: '01J00000000000000BUREAU',
    exp: Date.now() + 60_000,
  });
const land = async (env: Record<string, unknown>, token: string) =>
  app.request(`/api/integrations/fortnox/connect?token=${encodeURIComponent(token)}`, {}, env);
const landing = async (env: Record<string, unknown>) => {
  const res = await land(env, await roundToken());
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!).searchParams.get('scope');
};

describe('the scopes the Fortnox consent redirect requests', () => {
  it('asks for the ledger, the invoices and the invoices\' files by default', async () => {
    expect(await landing(base)).toBe('bookkeeping companyinformation supplierinvoice archive connectfile');
  });

  it('lets FORTNOX_SCOPES replace the default whole, not add to it', async () => {
    expect(await landing({ ...base, FORTNOX_SCOPES: 'bookkeeping' })).toBe('bookkeeping');
  });
});

/** The key a platform round's state is verified with is the dashboard's connect-state key alone. */
describe('a platform round at the landing and the callback', () => {
  const callback = (env: Record<string, unknown>, state: string) =>
    app.request(`/api/integrations/fortnox/callback?state=${encodeURIComponent(state)}&code=code-1`, {}, env);

  it('refuses a round signed with the platform secret as not valid', async () => {
    const res = await land(base, await roundToken(PLATFORM_SECRET));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('no longer accepted');
    expect((await callback(base, await roundToken(PLATFORM_SECRET))).status).toBe(403);
  });

  it.each([
    ['unset', { ...base, CONNECT_STATE_KEY: undefined }],
    ['equal to the platform secret', { ...base, CONNECT_STATE_KEY: PLATFORM_SECRET }],
  ])('answers "not configured" when the key is %s, and connects nothing', async (_, env) => {
    for (const res of [await land(env, await roundToken(PLATFORM_SECRET)), await callback(env, await roundToken(PLATFORM_SECRET))]) {
      expect(res.status).toBe(503);
      expect(await res.text()).toContain('Connect is not configured');
    }
  });
});
