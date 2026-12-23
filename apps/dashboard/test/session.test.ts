import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { BACKCHANNEL_LOGOUT_PATH, PLATFORM_IDENTITY_PROVIDER, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mintSession, type LogoutToken, type SessionRef } from '@substrat-run/oidc-rp';
import { MODULES, provisionDashboard } from '../src/index.js';
import { signedInUser, type SessionEnv } from '../src/session.js';
import { SERVICE_TOKEN, tenantPlane } from './tenant-plane.js';

/**
 * A session ended at the issuer ends here (OpenID Connect Back-Channel Logout): the worker, with the
 * real session cookie and a really signed logout token. Which rows end which sessions is
 * `vertical-auth`'s `ended-sessions.test.ts`; the store here answers for a `sid` alone.
 */

const shared = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      return new Proxy(shared.host as object, {
        get(t, key) {
          if (key === 'registerModule' || key === 'registerExecutor') return () => undefined;
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));

// Through a variable: `tsconfig.json` excludes `src/worker.ts` (see findings-role-gate.test.ts).
const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown, ctx?: unknown): Response | Promise<Response> };
};

const ISSUER = 'https://issuer.test';
const ALT_ISSUER = 'https://alt-issuer.test';
const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const keys = (await crypto.subtle.generateKey({ ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['sign', 'verify'])) as CryptoKeyPair;
const jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);

async function logoutToken(claims: { iss: string; aud: string; sid: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = { iat: now, exp: now + 120, jti: ulid(), events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims };
  const signed = `${b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'logout+jwt' }))}.${b64(JSON.stringify(payload))}`;
  return `${signed}.${b64(new Uint8Array(await crypto.subtle.sign(RS256.name, keys.privateKey, new TextEncoder().encode(signed))))}`;
}

/** The deployment's store, as its RPC answers, for `sid`s. `asks` counts the reads. */
function endedSessions() {
  const rows: LogoutToken[] = [];
  const store = { asks: 0, failing: false };
  const stub = {
    recordLogout: async (token: LogoutToken) => {
      if (store.failing) throw new Error('the store is unreachable');
      rows.push(token);
    },
    sessionEndedBy: async (session: SessionRef) => {
      store.asks += 1;
      if (store.failing) throw new Error('the store is unreachable');
      return rows.filter((row) => row.sid === session.issuerSid).map((row) => row.issuer);
    },
  };
  return { binding: { idFromName: (name: string) => name, get: () => stub } as unknown as DurableObjectNamespace, store };
}

let dir: string;
let host: SqliteScopeHost;
const team = tenantId.parse(ulid());
let ended: ReturnType<typeof endedSessions>;
let env: SessionEnv & Record<string, unknown>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-dashboard-session-'));
  host = new SqliteScopeHost({ dir });
  shared.host = host;
  for (const m of MODULES) host.registerModule(m);
  const staff = platformActorId.parse(ulid());
  const [dash, owner] = [scopeId.parse(ulid()), principalId.parse(ulid())];
  await provisionDashboard(host, { tenantId: team, scopeId: dash, owner, slug: 'acme', name: 'Acme' });
  await host.admin.registerIdentityPool(staff, { provider: PLATFORM_IDENTITY_PROVIDER, topology: 'central', tenantId: null });
  await host.admin.linkIdentity(staff, { provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'ann', principal: owner, tenantId: team, scopeId: dash });
  const plane = tenantPlane(host, staff);
  env = {
    OIDC_ISSUER: ISSUER,
    OIDC_CLIENT_ID: 'dashboard',
    OIDC_CLIENT_SECRET: 'unused',
    SESSION_SECRET: 'test-session-secret-0000000000000001',
    SCOPE: {},
    CONTROL_PLANE: {},
    CP_SERVICE_TOKEN: SERVICE_TOKEN,
    CP_PUBLIC_URL: 'https://plane.test/api',
    GITHUB_APP_ID: '1',
    GITHUB_APP_SLUG: 'substrat-test',
    GITHUB_APP_PRIVATE_KEY: 'unused',
    CONTROL_PLANE_SVC: {
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        const u = new URL(String(url));
        return plane.request(u.pathname.replace(/^\/api/, '') + u.search, init);
      },
    },
  };
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({ issuer: url.origin, authorization_endpoint: `${url.origin}/a`, token_endpoint: `${url.origin}/t`, jwks_uri: `${url.origin}/jwks` });
    }
    if (url.pathname === '/jwks') return Response.json({ keys: [{ ...jwk, alg: 'RS256', kid: 'k1' }] });
    return new Response('unexpected call', { status: 500 });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  ended = endedSessions();
  env = { ...env, ENDED_SESSIONS: ended.binding };
});

const cookieOf = async (sid: string) => `sb_session=${await mintSession(env, { id: 'ann', email: 'ann@acme.test', emailVerified: true }, 3600, undefined, sid)}`;
const ctx = { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined), passThroughOnException: () => undefined };
const get = (path: string, cookie: string, method = 'GET') => app.request(path, { method, headers: { cookie } }, env, ctx);
const logout = async (claims: { iss: string; aud: string; sid: string }, using: unknown = env) =>
  app.request(BACKCHANNEL_LOGOUT_PATH, { method: 'POST', body: new URLSearchParams({ logout_token: await logoutToken(claims) }) }, using);

describe('a session ended at the issuer', () => {
  it('ends here on every door that reads the cookie, and the same person\'s other session stands', async () => {
    const [cookie, other] = [await cookieOf('s-1'), await cookieOf('s-2')];
    const connect = await get(`/api/teams/${team}/github/connect`, cookie, 'POST');
    expect(connect.status, await connect.clone().text()).toBe(200);
    const state = new URL(((await connect.json()) as { url: string }).url).searchParams.get('state')!;
    const doors = ['/api/me', `/api/teams/${team}/apps`, `/api/github/callback?installation_id=1&state=${encodeURIComponent(state)}`];
    const statuses = async (as: string) => {
      const answers: number[] = [];
      for (const door of doors) answers.push((await get(door, as)).status);
      return answers;
    };
    const before = await statuses(cookie);
    expect(before.slice(0, 2)).toEqual([200, 200]);
    // Past the session check, and stopped by the App key this suite does not have.
    expect(before[2]).not.toBe(403);

    expect((await logout({ iss: ISSUER, aud: 'dashboard', sid: 's-1' })).status).toBe(200);

    expect(await statuses(cookie)).toEqual([401, 401, 403]);
    expect(await statuses(other)).toEqual(before);
  });

  it('takes the alternate issuer\'s word only while that issuer is set up', async () => {
    const claims = { iss: ALT_ISSUER, aud: 'dashboard-alt', sid: 's-1' };
    const withAlternate = { ...env, OIDC_ALT_ISSUER: ALT_ISSUER, OIDC_ALT_CLIENT_ID: 'dashboard-alt', OIDC_ALT_CLIENT_SECRET: 'unused' };
    expect((await logout(claims)).status).toBe(400);
    expect((await logout(claims, withAlternate)).status).toBe(200);
    const me = async (using: unknown) => (await app.request('/api/me', { headers: { cookie: await cookieOf('s-1') } }, using, ctx)).status;
    expect([await me(withAlternate), await me(env)]).toEqual([401, 200]);
  });

  it('is not taken to stand while the store cannot answer, and a logout it cannot take is asked for again', async () => {
    const cookie = await cookieOf('s-1');
    ended.store.failing = true;
    expect((await get('/api/me', cookie)).status).toBe(503);
    const claims = { iss: ISSUER, aud: 'dashboard', sid: 's-1' };
    expect((await logout(claims)).status).toBe(503);
    expect((await logout(claims, { ...env, ENDED_SESSIONS: undefined })).status).toBe(503);
  });
});

it('asks the store once for a request, and again for the next', async () => {
  const twice = new Hono<{ Bindings: SessionEnv }>().get('/', async (c) => c.json([(await signedInUser(c))?.id, (await signedInUser(c))?.id]));
  const headers = { cookie: await cookieOf('s-1') };
  expect(await (await twice.request('/', { headers }, env)).json()).toEqual(['ann', 'ann']);
  expect(ended.store.asks).toBe(1);
  await twice.request('/', { headers }, env);
  expect(ended.store.asks).toBe(2);
});

/** What keeps a sixth read of the cookie from skipping the question, and a deploy from having no store to ask. */
describe('the one session check', () => {
  const root = new URL('..', import.meta.url).pathname;
  it('is the only place the worker verifies the cookie', () => {
    const readers = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && /\b(verifySession(Envelope)?|sessionFromHeaders)\b/.test(readFileSync(join(root, 'src', file), 'utf8')));
    expect(readers).toEqual(['session.ts']);
  });

  it('has its store bound, and its class created, in production and in TEST', () => {
    const config = readFileSync(join(root, 'wrangler.jsonc'), 'utf8').split('"env": {');
    expect(config).toHaveLength(2);
    for (const environment of config) {
      expect(environment).toContain('{ "name": "ENDED_SESSIONS", "class_name": "EndedSessionsDO" }');
      expect(environment).toContain('{ "tag": "v4", "new_sqlite_classes": ["EndedSessionsDO"] }');
    }
  });
});
