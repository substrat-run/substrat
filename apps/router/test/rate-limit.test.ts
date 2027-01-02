import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import { DEFAULT_RATE_LIMITS, parseRateLimits, PROBLEM_CONTENT_TYPE, ROUTER_REQUEST_POINT, type RateLimiter } from '@substrat-run/contracts';
import worker, { type Env } from '../src/worker.js';
import { parsePublicDeliveryPolicy } from '../src/rate-limit-policy.js';
import { TEST_ROUTER_KEY } from './wire-key.js';

/**
 * #130: the router counts every resolved request against two budgets before it dispatches.
 * The fake limiter is an exact counter with a settable limit — what the test owns is the
 * KEY each request is counted under, which is the whole of the isolation argument.
 */

const T1 = '01JZ0000000000000000000001';
const T2 = '01JZ0000000000000000000003';
const S1 = '01JZ0000000000000000000002';
const S2 = '01JZ0000000000000000000004';
const SECRET = 'shhh';

/** A counter over keys, failing a key's `limit + 1`th request — Cloudflare's binding, exactly. */
function counter(limit: number) {
  const counts = new Map<string, number>();
  const limiter: RateLimiter = {
    limit: async ({ key }) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
  return { limiter, keys: () => [...counts.keys()] };
}

const route = (tenant: string, scope: string, surface = 'app') => ({
  tenant_id: tenant,
  scope_id: scope,
  vertical_slug: 'fsm',
  surface,
  region: null,
  status: 'active',
  // Dispatched on only where a test binds the namespace; every other test serves through `VERTICAL_FSM`.
  deployment_ref: 'fsm-01ky535a',
});

function envWith(over: Partial<Env> = {}) {
  const dispatched: Request[] = [];
  const rows: Record<string, ReturnType<typeof route>> = {
    'acme.example.com': route(T1, S1),
    'other.example.com': route(T2, S2),
    // #3706: a public delivery surface of the same two installs.
    'media.acme.example.com': route(T1, S1, 'media'),
    'media.other.example.com': route(T2, S2, 'media'),
  };
  const env = {
    WIRE_ROUTER_KEY: TEST_ROUTER_KEY,
    CONTROL_PLANE: { idFromName: () => 'id', get: () => ({ readRoute: async (h: string) => rows[h] }) },
    VERTICAL_FSM: {
      fetch: async (req: Request) => {
        dispatched.push(req);
        return new Response('ok');
      },
    },
    RATE_LIMITS: { credential: { limit: 2, period: 60 }, ip: { limit: 100, period: 10 } },
    ...over,
  } as unknown as Env;
  return { env, dispatched };
}

const call = (env: Env, host: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://${host}/api/repairs`, { headers: { 'cf-connecting-ip': '203.0.113.7', ...headers } }), env);

afterEach(() => vi.restoreAllMocks());

describe('router rate limiting (#130)', () => {
  it('lets a request under the limit through, saying which policies counted it', async () => {
    const { env, dispatched } = envWith({ RATE_LIMIT_CREDENTIAL: counter(2).limiter, RATE_LIMIT_IP: counter(100).limiter });
    const res = await call(env, 'acme.example.com', { authorization: 'Bearer a' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok');
    expect(dispatched).toHaveLength(1);
    expect(res.headers.get('RateLimit-Policy')).toBe('"credential";q=2;w=60, "ip";q=100;w=10');
  });

  it('uses the string budgets for separate per-key objects when native counters are absent', async () => {
    const take = vi.fn(async ({ limit }: { limit: number }) => ({ success: limit > 2 }));
    const getByName = vi.fn(() => ({ take }));
    const { env, dispatched } = envWith({ RATE_LIMIT_DO: { getByName } as unknown as Env['RATE_LIMIT_DO'] });
    env.RATE_LIMITS = JSON.stringify(env.RATE_LIMITS);
    const res = await call(env, 'acme.example.com', { authorization: 'Bearer a' });
    expect(res.status).toBe(429);
    expect(dispatched).toHaveLength(0);
    expect(getByName).toHaveBeenCalledWith(expect.stringMatching(/^credential:.+/));
    expect(getByName).toHaveBeenCalledWith(expect.stringMatching(/^ip:.+/));
    expect(take).toHaveBeenCalledWith({ limit: 2, period: 60 });
    expect(take).toHaveBeenCalledWith({ limit: 100, period: 10 });
  });

  it('refuses the request over the limit with a 429 problem, Retry-After, and no dispatch', async () => {
    const getByName = vi.fn();
    const { env, dispatched } = envWith({
      RATE_LIMIT_CREDENTIAL: counter(2).limiter,
      RATE_LIMIT_DO: { getByName } as unknown as Env['RATE_LIMIT_DO'],
    });
    const headers = { authorization: 'Bearer a' };
    expect((await call(env, 'acme.example.com', headers)).status).toBe(200);
    expect((await call(env, 'acme.example.com', headers)).status).toBe(200);
    const res = await call(env, 'acme.example.com', headers);
    expect(res.status).toBe(429);
    expect(res.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(res.headers.get('RateLimit')).toBe('"credential";r=0;t=60');
    // Only the bucket that is bound is named: the address budget was never counted.
    expect(res.headers.get('RateLimit-Policy')).toBe('"credential";q=2;w=60');
    expect(await res.json()).toMatchObject({
      type: 'https://substrat.net/errors/rate-limited',
      status: 429,
      code: 'rate_limited',
      retryAfter: 60,
      instance: '/api/repairs',
    });
    expect(dispatched).toHaveLength(2);
    expect(getByName).not.toHaveBeenCalled();
  });

  it('records a refusal under the tenant, with its problem code', async () => {
    const points: { indexes: string[]; blobs: string[]; doubles: number[] }[] = [];
    const logged: string[] = [];
    const { env } = envWith({
      RATE_LIMIT_CREDENTIAL: counter(0).limiter,
      ANALYTICS: { writeDataPoint: (p: (typeof points)[number]) => points.push(p) } as unknown as AnalyticsEngineDataset,
      DISPATCH: { get: () => ({ fetch: async () => new Response('ok') }) } as unknown as Env['DISPATCH'],
    });
    vi.spyOn(console, 'log').mockImplementation((line: string) => void logged.push(line));
    expect((await call(env, 'acme.example.com')).status).toBe(429);
    // K-58, #3373: refused before the dispatch, so the line names no deployment it was handed to.
    const line = JSON.parse(logged.find((l) => l.includes('"router":"request"'))!) as Record<string, unknown>;
    expect(line).toMatchObject({ tenantId: T1, status: 429 });
    expect(line).not.toHaveProperty('deploymentRef');
    expect(points).toHaveLength(1);
    expect(points[0]!.indexes).toEqual([T1]);
    expect(points[0]!.blobs[6]).toBe('rate_limited');
    expect(points[0]!.doubles[1]).toBe(429);
    // #2501: read through the published layout, as the request rollup does, the refusal is a 4xx
    // and a 429, which is what keeps it apart from the requests a vertical served.
    const read = (ordinal: string): unknown => {
      const [, kind, n] = /^(index|blob|double)(\d+)$/.exec(ordinal)!;
      return (kind === 'index' ? points[0]!.indexes : kind === 'blob' ? points[0]!.blobs : points[0]!.doubles)[Number(n) - 1];
    };
    expect(read(ROUTER_REQUEST_POINT.tenantId)).toBe(T1);
    expect(read(ROUTER_REQUEST_POINT.statusClass)).toBe('4xx');
    expect(read(ROUTER_REQUEST_POINT.status)).toBe(429);
    expect(read(ROUTER_REQUEST_POINT.problemCode)).toBe('rate_limited');
  });

  it('gives two tokens independent budgets', async () => {
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(2).limiter });
    for (let i = 0; i < 2; i++) await call(env, 'acme.example.com', { authorization: 'Bearer a' });
    expect((await call(env, 'acme.example.com', { authorization: 'Bearer a' })).status).toBe(429);
    expect((await call(env, 'acme.example.com', { authorization: 'Bearer b' })).status).toBe(200);
  });

  it('gives two tenants independent budgets, even for the same token from the same address', async () => {
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(2).limiter, RATE_LIMIT_IP: counter(2).limiter });
    const headers = { authorization: 'Bearer shared' };
    for (let i = 0; i < 2; i++) await call(env, 'acme.example.com', headers);
    expect((await call(env, 'acme.example.com', headers)).status).toBe(429);
    expect((await call(env, 'other.example.com', headers)).status).toBe(200);
  });

  it('gives two session cookies behind one address independent budgets', async () => {
    // An office behind one NAT: every signed-in browser is its own caller, not one shared
    // address budget.
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(2).limiter });
    const alice = { cookie: 'theme=dark; sb_session=alice-session' };
    for (let i = 0; i < 2; i++) await call(env, 'acme.example.com', alice);
    expect((await call(env, 'acme.example.com', alice)).status).toBe(429);
    expect((await call(env, 'acme.example.com', { cookie: 'sb_session=bob-session; theme=dark' })).status).toBe(200);
  });

  it('counts a request with no credential by its address — and cookies that are not a session are not a credential', async () => {
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(2).limiter });
    await call(env, 'acme.example.com', { cookie: 'theme=dark' });
    await call(env, 'acme.example.com', { cookie: 'theme=light' });
    expect((await call(env, 'acme.example.com')).status).toBe(429);
    expect((await call(env, 'acme.example.com', { 'cf-connecting-ip': '198.51.100.2' })).status).toBe(200);
  });

  it('bounds a caller minting a fresh token per request by the address budget', async () => {
    const credential = counter(2);
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: credential.limiter, RATE_LIMIT_IP: counter(3).limiter });
    for (let i = 0; i < 3; i++) expect((await call(env, 'acme.example.com', { authorization: `Bearer fake-${i}` })).status).toBe(200);
    const res = await call(env, 'acme.example.com', { authorization: 'Bearer fake-3' });
    expect(res.status).toBe(429);
    expect(res.headers.get('RateLimit')).toBe('"ip";r=0;t=10');
    // The address is counted first, and a request it refused never counts against (or mints)
    // a credential key: the fourth invented token reached no credential counter.
    for (let i = 4; i < 20; i++) await call(env, 'acme.example.com', { authorization: `Bearer fake-${i}` });
    expect(credential.keys()).toHaveLength(3);
  });

  it('never puts a raw token or cookie into a key or a log line', async () => {
    const credential = counter(1);
    const ip = counter(1);
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void logged.push(line));
    vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: credential.limiter, RATE_LIMIT_IP: ip.limiter });
    await call(env, 'acme.example.com', { authorization: 'Bearer SECRET-TOKEN' });
    await call(env, 'acme.example.com', { cookie: 'sb_session=SECRET-COOKIE' });
    await call(env, 'acme.example.com', { authorization: 'Bearer SECRET-TOKEN' });
    const seen = [...credential.keys(), ...ip.keys(), ...logged].join('\n');
    expect(seen).not.toContain('SECRET');
    expect(credential.keys().every((k) => k.startsWith(`${T1}:${S1}:credential:`))).toBe(true);
  });

  it('fails OPEN when the limiter throws: the request is dispatched, and a line says why', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    const down: RateLimiter = { limit: async () => { throw new Error('rate limiter unreachable'); } };
    const { env, dispatched } = envWith({ RATE_LIMIT_CREDENTIAL: down, RATE_LIMIT_IP: counter(100).limiter });
    const res = await call(env, 'acme.example.com', { authorization: 'Bearer a' });
    expect(res.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    const line = JSON.parse(errors.find((e) => e.includes('rate-limit-unavailable'))!);
    expect(line).toMatchObject({ router: 'rate-limit-unavailable', tenantId: T1, scopeId: S1, buckets: ['credential'] });
  });

  it('fails OPEN, loudly, when bindings are declared but their budgets are not readable', async () => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    const { env, dispatched } = envWith({ RATE_LIMIT_CREDENTIAL: counter(0).limiter, RATE_LIMITS: { credential: { limit: 'lots' } } });
    expect((await call(env, 'acme.example.com')).status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(errors.some((e) => e.includes('rate-limit-unavailable'))).toBe(true);
  });

  it('lets a cross-origin, credentialed page READ its 429 and the headers it backs off by', async () => {
    // What a browser needs from a refusal the vertical never saw: the origin allowed with
    // credentials, and the rate-limit headers exposed. Without them the page sees a CORS
    // failure, not a delay, and keeps polling.
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(0).limiter });
    const res = await call(env, 'acme.example.com', { origin: 'https://app.example.org', cookie: 'sb_session=alice' });
    expect(res.status).toBe(429);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example.org');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(res.headers.get('access-control-expose-headers')).toBe('Retry-After, RateLimit, RateLimit-Policy');
    expect(res.headers.get('vary')).toBe('Origin');
    expect(res.headers.get('Retry-After')).toBe('60');
  });

  it('never counts or refuses a CORS preflight: it reaches the vertical', async () => {
    const credential = counter(0);
    const ip = counter(0);
    const { env, dispatched } = envWith({ RATE_LIMIT_CREDENTIAL: credential.limiter, RATE_LIMIT_IP: ip.limiter });
    const preflight = new Request('https://acme.example.com/api/repairs', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.org', 'access-control-request-method': 'POST', 'cf-connecting-ip': '203.0.113.7' },
    });
    const res = await worker.fetch(preflight, env);
    expect(res.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect([...credential.keys(), ...ip.keys()]).toEqual([]);
  });

  it('leaves a response the vertical gave to the vertical: no CORS from the router on a non-429', async () => {
    // The twin of the refusal policy. Reflecting any origin is safe only for a body holding
    // the requester's own rate state; on a vertical's response it would hand any site its data.
    const { env } = envWith({ RATE_LIMIT_CREDENTIAL: counter(5).limiter });
    const res = await call(env, 'acme.example.com', { origin: 'https://evil.example', cookie: 'sb_session=alice' });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('counts nothing and says nothing when no limiter is bound', async () => {
    const { env } = envWith({ RATE_LIMITS: undefined });
    const res = await call(env, 'acme.example.com');
    expect(res.status).toBe(200);
    expect(res.headers.get('RateLimit-Policy')).toBeNull();
  });
});

describe('a rate-limit policy per resolved surface (#3706)', () => {
  /** The public delivery policy on `media`, with its own address bucket. */
  const PUBLIC = { surfaces: ['media'], ip: { limit: 5, period: 10 } };
  function limiters() {
    return { credential: counter(2), ip: counter(3), publicIp: counter(5) };
  }
  function envOf(l: ReturnType<typeof limiters>, over: Partial<Env> = {}) {
    return envWith({
      RATE_LIMIT_CREDENTIAL: l.credential.limiter,
      RATE_LIMIT_IP: l.ip.limiter,
      RATE_LIMIT_PUBLIC_IP: l.publicIp.limiter,
      RATE_LIMITS: { credential: { limit: 2, period: 60 }, ip: { limit: 3, period: 60 } },
      RATE_LIMIT_PUBLIC: PUBLIC,
      ...over,
    });
  }
  const statuses = async (env: Env, host: string, n: number, headers: Record<string, string> = {}) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await call(env, host, headers)).status);
    return out;
  };

  it('keeps every surface on the default policy unless the router names it public', async () => {
    // Unconfigured, `media` is just a surface: the anonymous caller's credential budget is its address.
    const unconfigured = limiters();
    const { env: plain } = envOf(unconfigured, { RATE_LIMIT_PUBLIC: undefined });
    expect(await statuses(plain, 'media.acme.example.com', 3)).toEqual([200, 200, 429]);
    // Configured, a surface it does not name is counted exactly as before.
    const l = limiters();
    const { env } = envOf(l);
    const res = await call(env, 'acme.example.com');
    expect(res.headers.get('RateLimit-Policy')).toBe('"credential";q=2;w=60, "ip";q=3;w=60');
    expect(await statuses(env, 'acme.example.com', 2)).toEqual([200, 429]);
    expect(l.publicIp.keys()).toEqual([]);
  });

  it('counts an anonymous caller on a public surface by its address alone, at the public budget', async () => {
    // Many listeners behind one carrier address, no credential: past the default credential
    // budget (2), still served, until the public address budget (5) is spent.
    const l = limiters();
    const { env, dispatched } = envOf(l);
    const first = await call(env, 'media.acme.example.com', { range: 'bytes=0-1023', cookie: 'theme=dark' });
    expect(first.headers.get('RateLimit-Policy')).toBe('"ip";q=5;w=10');
    expect(await statuses(env, 'media.acme.example.com', 5, { range: 'bytes=1024-2047' })).toEqual([200, 200, 200, 200, 429]);
    const refused = await call(env, 'media.acme.example.com');
    expect(refused.headers.get('RateLimit')).toBe('"ip";r=0;t=10');
    expect(dispatched).toHaveLength(5);
    expect(l.credential.keys()).toEqual([]);
    expect(l.ip.keys()).toEqual([]);
  });

  it('still counts a caller presenting a credential per credential on a public surface', async () => {
    const l = limiters();
    const { env } = envOf(l);
    const bearer = { authorization: 'Bearer listener' };
    const first = await call(env, 'media.acme.example.com', bearer);
    expect(first.headers.get('RateLimit-Policy')).toBe('"credential";q=2;w=60, "ip";q=5;w=10');
    const res = await call(env, 'media.acme.example.com', bearer);
    expect(res.status).toBe(200);
    const over = await call(env, 'media.acme.example.com', bearer);
    expect(over.status).toBe(429);
    expect(over.headers.get('RateLimit')).toBe('"credential";r=0;t=60');
    // A session cookie is a credential too; another caller behind the address is not refused by it.
    expect(await statuses(env, 'media.acme.example.com', 1, { cookie: 'sb_session=other' })).toEqual([200]);
    expect(l.credential.keys()).toHaveLength(2);
    expect(l.ip.keys()).toEqual([]);
  });

  it('chooses the policy by the surface the directory resolved, never by the request', async () => {
    const l = limiters();
    const { env } = envOf(l);
    const claims = { 'x-substrat-surface': 'media' };
    expect(await statuses(env, 'acme.example.com', 3, claims)).toEqual([200, 200, 429]);
    expect(l.publicIp.keys()).toEqual([]);
  });

  it('keeps public budgets per install, and apart from the default address budget of the same install', async () => {
    const l = limiters();
    const { env } = envOf(l);
    expect(await statuses(env, 'media.acme.example.com', 6)).toEqual([200, 200, 200, 200, 200, 429]);
    // The other tenant's media, from the same address, has its own public budget.
    expect(await statuses(env, 'media.other.example.com', 1)).toEqual([200]);
    // The same install's app surface, from the same address, has not been charged for the media.
    expect(await statuses(env, 'acme.example.com', 1, { authorization: 'Bearer app' })).toEqual([200]);
    expect(l.publicIp.keys().map((k) => k.split(':').slice(0, 2).join(':')).sort()).toEqual([`${T1}:${S1}`, `${T2}:${S2}`]);
  });

  it.each([
    ['RATE_LIMIT_PUBLIC is malformed', { RATE_LIMIT_PUBLIC: { surfaces: ['media'], ip: { limit: 0, period: 10 } } }],
    ['RATE_LIMIT_PUBLIC names no surface', { RATE_LIMIT_PUBLIC: { surfaces: [], ip: { limit: 5, period: 10 } } }],
    ['RATE_LIMIT_PUBLIC_IP is not bound', { RATE_LIMIT_PUBLIC_IP: undefined }],
  ])('falls back to the default policy, never to no limit, when %s', async (_why, over) => {
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line: string) => void errors.push(line));
    const l = limiters();
    const { env } = envOf(l, over as Partial<Env>);
    expect(await statuses(env, 'media.acme.example.com', 3)).toEqual([200, 200, 429]);
    expect(l.publicIp.keys()).toEqual([]);
    expect(JSON.parse(errors[0]!)).toMatchObject({ router: 'rate-limit-policy-fallback', tenantId: T1, surface: 'media' });
  });
});

/** The two fields of wrangler's resolved config this reads. */
interface Resolved {
  vars: Record<string, unknown>;
  ratelimits: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
}
const readConfig = (config: string, env?: string): Resolved => unstable_readConfig({ config, env }) as Resolved;

describe('the deployed rate-limit configuration (#130)', () => {
  const config = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url).href);

  // A binding's limit is invisible at runtime, so the headers read `RATE_LIMITS`. Two copies
  // of one number drift silently unless something refuses the drift; this is that thing.
  it.each([undefined, 'test'])('says the same budgets twice, and only budgets the binding can hold (env %s)', (env) => {
    const read = readConfig(config, env);
    const declared = parseRateLimits(read.vars.RATE_LIMITS);
    expect(declared).toBeDefined();
    const bindings = Object.fromEntries(read.ratelimits.map((r) => [r.name, r.simple]));
    // #3706: the public delivery bucket, when one is configured, is held the same way — and a
    // binding without its policy, or a policy without its binding, is a red here too.
    const publicPolicy = read.vars.RATE_LIMIT_PUBLIC === undefined ? undefined : parsePublicDeliveryPolicy(read.vars.RATE_LIMIT_PUBLIC);
    if (read.vars.RATE_LIMIT_PUBLIC !== undefined) expect(publicPolicy).toBeDefined();
    expect(bindings).toEqual({
      RATE_LIMIT_CREDENTIAL: declared!.credential,
      RATE_LIMIT_IP: declared!.ip,
      ...(publicPolicy ? { RATE_LIMIT_PUBLIC_IP: publicPolicy.ip } : {}),
    });
    // Each bucket counts in a namespace of its own, so no bucket spends another's budget.
    const namespaces = read.ratelimits.map((r) => r.namespace_id);
    expect(new Set(namespaces).size).toBe(namespaces.length);
  });

  it('ships the conservative defaults, and keeps test counters apart from production', () => {
    const prod = readConfig(config);
    const test = readConfig(config, 'test');
    expect(parseRateLimits(prod.vars.RATE_LIMITS)).toEqual(DEFAULT_RATE_LIMITS);
    const prodNs = prod.ratelimits.map((r) => r.namespace_id);
    expect(test.ratelimits.some((r) => prodNs.includes(r.namespace_id))).toBe(false);
  });
});
