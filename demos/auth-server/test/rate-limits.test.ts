import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { buildAuth } from '../src/auth.js';
import {
  betterAuthRateLimit,
  carryAddress,
  CLIENT_AUTH_PATHS,
  CLIENT_AUTH_RULE,
  limitClientAuth,
  memoryStore,
  SHARED_WORKER_ADDRESS,
  RATE_LIMIT_BINDINGS,
  rateLimitsOn,
  reservationStore,
  routedStore,
  type AuthRateLimits,
  type LimitStore,
  type RateLimitBinding,
} from '../src/rate-limits.js';

/**
 * K-83 Q9: the issuer's limits behind one interface. Off, Better Auth is built as before, and in a
 * runtime without `NODE_ENV=production` (every one of this issuer's) that means no limit at all.
 * On, a credential's limit is counted exactly and plain traffic may go to Cloudflare's binding.
 */

const ORIGIN = 'http://localhost:8877';
const IP_HEADER = 'x-test-client-ip';

function authWith(rateLimits?: AuthRateLimits) {
  const db = new Database(':memory:');
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  const auth = buildAuth({
    database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test' },
    ...(rateLimits ? { rateLimits } : {}),
  });
  return (path: string, ip: string, init?: RequestInit) =>
    auth.handler(new Request(`${ORIGIN}${path}`, { ...init, headers: { ...(init?.headers as object), [IP_HEADER]: ip, origin: ORIGIN } }) as never);
}

const wrongPassword = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'nobody@auth.test', password: 'not-the-password' }),
};

/** A binding that answers as told and records what it was asked. */
function fakeBinding(success: boolean): RateLimitBinding & { keys: string[] } {
  const keys: string[] = [];
  return { keys, limit: async ({ key }) => (keys.push(key), { success }) };
}

describe('the switch', () => {
  it('reads only `on`, so an unset or other value leaves Better Auth as it was', () => {
    expect([undefined, '', 'off', 'true', '1'].map(rateLimitsOn)).toEqual([false, false, false, false, false]);
    expect([' on', 'ON'].map(rateLimitsOn)).toEqual([true, true]);
  });

  it('off: password guesses from one address are not limited; on: the fourth in ten seconds is', async () => {
    const off = authWith();
    const offStatuses = [];
    for (let i = 0; i < 5; i++) offStatuses.push((await off('/api/auth/sign-in/email', '198.51.100.7', wrongPassword)).status);
    expect(offStatuses).toEqual([401, 401, 401, 401, 401]);

    const binding = fakeBinding(true);
    const on = authWith({ exact: memoryStore(), store: routedStore({ exact: memoryStore(), bindings: { AUTH_RATE_LIMIT_TRAFFIC: binding }, issuer: 'iss' }), clientIpHeader: IP_HEADER });
    const onStatuses = [];
    for (let i = 0; i < 4; i++) onStatuses.push((await on('/api/auth/sign-in/email', '198.51.100.7', wrongPassword)).status);
    expect(onStatuses).toEqual([401, 401, 401, 429]);
    // Another address has its own count, and the password's limit never reached the binding.
    expect((await on('/api/auth/sign-in/email', '198.51.100.8', wrongPassword)).status).toBe(401);
    expect(binding.keys).toEqual([]);

    // Plain traffic goes to the binding, under this issuer's name, and its refusal is a 429.
    expect((await on('/api/auth/get-session', '198.51.100.7')).status).toBe(200);
    expect(binding.keys).toEqual(['iss|198.51.100.7|/get-session']);

    // Passwords sent from a Worker are counted: the Worker range (folded to its /64 by Better
    // Auth) is one bucket on a credential path, and an address a same-zone Worker chose itself
    // (it arrives with `CF-Worker`) joins it. A person's browser keeps its own count.
    const fromWorkers = [];
    for (let i = 0; i < 3; i++) fromWorkers.push((await on('/api/auth/sign-in/email', SHARED_WORKER_ADDRESS, wrongPassword)).status);
    const relayed = { ...wrongPassword, headers: { ...wrongPassword.headers, 'cf-worker': 'apps.example' } };
    fromWorkers.push((await on('/api/auth/sign-in/email', '203.0.113.50', relayed)).status);
    expect(fromWorkers).toEqual([401, 401, 401, 429]);
    expect((await on('/api/auth/sign-in/email', '198.51.100.9', wrongPassword)).status).toBe(401);
    // Plain traffic from the Worker range stays uncounted: hosted apps' servers share it.
    expect((await on('/api/auth/get-session', SHARED_WORKER_ADDRESS)).status).toBe(200);
    expect(binding.keys).toEqual(['iss|198.51.100.7|/get-session']);
  });
});

describe('routing', () => {
  const rule = RATE_LIMIT_BINDINGS.AUTH_RATE_LIMIT_TRAFFIC;
  const counting = (): LimitStore & { keys: string[] } => {
    const keys: string[] = [];
    return { keys, consume: async (key) => (keys.push(key), { allowed: true, retryAfter: null }) };
  };

  it('keeps every credential path on the exact store, whatever its rule', async () => {
    const exact = counting();
    const binding = fakeBinding(false);
    const store = routedStore({ exact, bindings: { AUTH_RATE_LIMIT_TRAFFIC: binding }, issuer: 'iss' });
    const paths = ['/sign-in/email', '/sign-up/email', '/request-password-reset', '/reset-password/x', '/phone/verify', '/bankid/email/verify', '/invitation/password', '/verify-password', '/delete-user', '/delete-user/callback', '/supabase/session'];
    for (const path of paths) expect((await store.consume(`1.2.3.4|${path}`, rule)).allowed).toBe(true);
    expect(exact.keys).toHaveLength(paths.length);
    expect(binding.keys).toEqual([]);
  });

  it('sends plain traffic to the binding bound for its rule, and to the exact store when none is', async () => {
    const exact = counting();
    const binding = fakeBinding(false);
    const store = routedStore({ exact, bindings: { AUTH_RATE_LIMIT_TRAFFIC: binding }, issuer: 'iss' });
    expect(await store.consume('1.2.3.4|/oauth2/authorize', rule)).toEqual({ allowed: false, retryAfter: rule.window });
    // A rule with another count or window has no binding (Cloudflare allows 10 or 60 seconds).
    expect((await store.consume('1.2.3.4|/oauth2/authorize', { window: 30, max: 100 })).allowed).toBe(true);
    // No binding at all: local, the node suites, a pushed issuer.
    expect((await routedStore({ exact, issuer: 'iss' }).consume('1.2.3.4|/jwks', rule)).allowed).toBe(true);
    expect(binding.keys).toEqual(['iss|1.2.3.4|/oauth2/authorize']);
    expect(exact.keys).toEqual(['1.2.3.4|/oauth2/authorize', '1.2.3.4|/jwks']);
  });

  it('counts no plain traffic with no caller address or from the Worker range, and a credential path from it as one bucket', async () => {
    const exact = counting();
    const binding = fakeBinding(false);
    const store = routedStore({ exact, bindings: { AUTH_RATE_LIMIT_TRAFFIC: binding }, issuer: 'iss' });
    for (const key of ['no-trusted-ip|/jwks', 'no-trusted-ip|/oauth2/register', '2a06:98c0:3600:0000:0000:0000:0000:0000|/oauth2/authorize']) {
      expect((await store.consume(key, rule)).allowed).toBe(true);
    }
    expect([exact.keys, binding.keys]).toEqual([[], []]);
    // On a credential path the Worker range is counted, as one bucket.
    await store.consume('2a06:98c0:3600:0000:0000:0000:0000:0000|/sign-in/email', rule);
    expect(exact.keys).toEqual(['2a06:98c0:3600:0000:0000:0000:0000:0000|/sign-in/email']);
  });

  it('counts exactly when the binding fails, rather than failing the request', async () => {
    const exact = counting();
    const broken: RateLimitBinding = { limit: async () => { throw new Error('unavailable'); } };
    const store = routedStore({ exact, bindings: { AUTH_RATE_LIMIT_TRAFFIC: broken }, issuer: 'iss' });
    expect((await store.consume('1.2.3.4|/jwks', rule)).allowed).toBe(true);
    expect(exact.keys).toEqual(['1.2.3.4|/jwks']);
  });

  it('keeps each count for its own window when pruning for another rule', async () => {
    let now = 0;
    const store = memoryStore(() => now);
    const reset = { window: 60, max: 1 };
    await store.consume('1.2.3.4|/request-password-reset', reset);
    now = 11_000;
    for (let i = 0; i <= 10_000; i++) await store.consume(`k${i}`, { window: 10, max: 100 });
    expect(store.over('1.2.3.4|/request-password-reset', reset)).toBe(true);
  });

  it('declares in wrangler.jsonc the limit and period the code assumes for each binding', () => {
    const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
    for (const [name, { window, max }] of Object.entries(RATE_LIMIT_BINDINGS)) {
      expect(config).toMatch(new RegExp(`"name": "${name}", "namespace_id": "\\d+", "simple": \\{ "limit": ${max}, "period": ${window} \\}`));
    }
  });
});

describe('the issuer’s own counters', () => {
  /** The two adapter calls a reservation makes, over a map, recording identifiers and expiries. */
  function adapters(now: number) {
    const rows = new Map<string, { value: string; expiresAt: Date }>();
    return {
      rows,
      internalAdapter: {
        reserveVerificationValue: async (d: { identifier: string; value: string; expiresAt: Date }) =>
          rows.has(d.identifier) ? null : (rows.set(d.identifier, { value: d.value, expiresAt: d.expiresAt }), d),
      },
      adapter: {
        deleteMany: async ({ where }: { where: { field: string; value: unknown }[] }) => {
          const id = where.find((w) => w.field === 'identifier')!.value as string;
          const row = rows.get(id);
          if (row && row.expiresAt.getTime() < now) rows.delete(id);
        },
      },
    };
  }

  it('keep the identifiers, values and expiries erasure reads: a cooldown is one row, a budget its slots', async () => {
    const now = 1_000_000;
    const ctx = adapters(now);
    const cooldown = reservationStore(ctx, 'cooldown', 'sent', () => now);
    expect((await cooldown.consume('phone-send:u1', { window: 60, max: 1 })).allowed).toBe(true);
    expect((await cooldown.consume('phone-send:u1', { window: 60, max: 1 })).allowed).toBe(false);
    const budget = reservationStore(ctx, 'budget', 'attempt', () => now);
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push((await budget.consume('bankid-email-attempt:t', { window: 600, max: 3 })).allowed);
    expect(answers).toEqual([true, true, true, false]);
    expect([...ctx.rows].map(([id, r]) => [id, r.value, r.expiresAt.getTime() - now])).toEqual([
      ['phone-send:u1', 'sent', 60_000],
      ['bankid-email-attempt:t:0', 'attempt', 600_000],
      ['bankid-email-attempt:t:1', 'attempt', 600_000],
      ['bankid-email-attempt:t:2', 'attempt', 600_000],
    ]);
  });

  it('let a lapsed cooldown go before reserving it again', async () => {
    const ctx = adapters(2_000_000);
    ctx.rows.set('github-email-send:a', { value: 'sent', expiresAt: new Date(1_999_999) });
    expect((await reservationStore(ctx, 'cooldown', 'sent', () => 2_000_000).consume('github-email-send:a', { window: 60, max: 1 })).allowed).toBe(true);
  });
});

describe('the paths a client authenticates on', () => {
  const SECRETS: Record<string, string> = { 'app-a': 'secret-a', 'app-b': 'secret-b' };
  /** Authenticates as the token endpoint does: a known id with its secret, else 401 `invalid_client`. */
  const issuer = async (request: Request) => {
    const [id, secret] = atob((request.headers.get('authorization') ?? '').slice(6)).split(':');
    return id && SECRETS[id] === secret
      ? Response.json({ access_token: 't' })
      : Response.json({ error: 'invalid_client' }, { status: 401 });
  };
  const handlerWith = () => limitClientAuth(issuer as never, { store: memoryStore(), exact: memoryStore(), clientIpHeader: IP_HEADER }, '/api/auth');
  const token = (handle: ReturnType<typeof handlerWith>, id: string, secret: string, ip: string) =>
    handle(new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}`, 'content-type': 'application/x-www-form-urlencoded', [IP_HEADER]: ip },
      body: 'grant_type=client_credentials',
    }) as never).then((r) => r.status);

  it('are not counted per address by Better Auth', () => {
    const { rateLimit } = betterAuthRateLimit({ store: memoryStore(), exact: memoryStore(), clientIpHeader: IP_HEADER });
    expect(rateLimit?.customRules).toEqual(Object.fromEntries(CLIENT_AUTH_PATHS.map((p) => [p, false])));
  });

  it('count an app from the shared Worker address by its own id, and nobody can raise another app’s count', async () => {
    const handle = handlerWith();
    // Someone naming app B with a wrong secret, past any limit: refused, never counted to B.
    for (let i = 0; i <= CLIENT_AUTH_RULE.max; i++) expect(await token(handle, 'app-b', 'guess', SHARED_WORKER_ADDRESS)).toBe(401);
    for (let i = 0; i < CLIENT_AUTH_RULE.max; i++) await token(handle, 'app-a', 'secret-a', SHARED_WORKER_ADDRESS);
    expect(await token(handle, 'app-a', 'secret-a', SHARED_WORKER_ADDRESS)).toBe(429);
    expect(await token(handle, 'app-b', 'secret-b', SHARED_WORKER_ADDRESS)).toBe(200);
  });

  it('count a client check the issuer builds itself under the caller it was built for', async () => {
    const handle = handlerWith();
    const outer = new Request(`${ORIGIN}/oauth/token`, { headers: { [IP_HEADER]: '198.51.100.11' } }) as never;
    const inner = () => new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa('app-a:guess')}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    }) as never;
    for (let i = 0; i < CLIENT_AUTH_RULE.max; i++) await handle(carryAddress(inner(), outer, IP_HEADER) as never);
    expect((await handle(carryAddress(inner(), outer, IP_HEADER) as never)).status).toBe(429);
    // Built without carrying an address, it is nobody's: never one bucket for every caller.
    for (let i = 0; i <= CLIENT_AUTH_RULE.max; i++) expect((await handle(inner() as never)).status).toBe(401);
  });

  it('count refusals from any other address by that address', async () => {
    const handle = handlerWith();
    for (let i = 0; i < CLIENT_AUTH_RULE.max; i++) expect(await token(handle, 'app-a', 'guess', '198.51.100.9')).toBe(401);
    expect(await token(handle, 'app-a', 'secret-a', '198.51.100.9')).toBe(429);
    expect(await token(handle, 'app-a', 'secret-a', '198.51.100.10')).toBe(200);
  });
});
