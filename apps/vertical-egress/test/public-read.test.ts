import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicReadLine, PUBLIC_READ_LINE_URL, PUBLIC_READ_TIMEOUT_MS, PUBLIC_READ_URL_HEADER } from '@substrat-run/contracts';
import worker, { publicReadTimeoutMs, type Env, type OutboundPolicy } from '../src/worker.js';
import { admitRead, PublicReadBudget, recordBytes, reservationOf, type BudgetDay } from '../src/public-read-budget.js';

/**
 * D-86: a public read, for an app's worker. The version declares it (`publicRead` on the dispatch's
 * outbound policy, from the manifest); the egress worker admits a request to a host the version did
 * not declare only as a read that cannot act as the tenant, behind `PUBLIC_READ=on`.
 */

const policy = (over: Partial<OutboundPolicy> = {}): OutboundPolicy => ({
  slug: 'feeds',
  tenant: 'tenant-a',
  hosts: ['api.declared.example'],
  publicRead: { maxBytes: 16 },
  ...over,
});

const meterInto = (points: unknown[]) =>
  ({ writeDataPoint: (p: unknown) => void points.push(p) }) as unknown as AnalyticsEngineDataset;

/** A budget namespace over the real `PublicReadBudget`, one in-memory object per name. */
function budgets() {
  const days = new Map<string, BudgetDay>();
  const objects = new Map<string, PublicReadBudget>();
  const ns = {
    idFromName: (name: string) => name,
    get: (name: string) => {
      let o = objects.get(name);
      if (!o) {
        const storage = {
          get: async (k: string) => days.get(`${name}:${k}`),
          put: async (k: string | Record<string, unknown>, v?: unknown) => {
            for (const [key, value] of typeof k === 'string' ? [[k, v] as const] : Object.entries(k)) days.set(`${name}:${key}`, value as BudgetDay);
          },
          delete: async (k: string) => days.delete(`${name}:${k}`),
          deleteAll: async () => {
            for (const key of [...days.keys()]) if (key.startsWith(`${name}:`)) days.delete(key);
          },
        };
        o = new PublicReadBudget({ storage } as unknown as DurableObjectState);
        objects.set(name, o);
      }
      const obj = o;
      return { fetch: (url: string, init: RequestInit) => obj.fetch(new Request(url, init)) };
    },
  };
  return { ns: ns as unknown as DurableObjectNamespace, day: (name: string) => days.get(`${name}:day`) };
}

const envWith = (over: Partial<Env> = {}): Env => ({
  PUBLIC_READ_BUDGET: budgets().ns,
  ROUTER: { fetch: vi.fn() } as unknown as Fetcher,
  PLATFORM_BASE_DOMAINS: 'substrat.run',
  PLATFORM_CP_URL: 'https://console.substrat.net',
  PUBLIC_READ: 'on',
  OUTBOUND_POLICY: policy(),
  ...over,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a public read (D-86)', () => {
  it('reads an undeclared public host without credentials either way, and meters its bytes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      sent.push(new Request(input, init));
      return new Response('feed body', { status: 200, headers: { 'set-cookie': 'sid=1', 'content-type': 'text/xml' } });
    });
    const points: { blobs: string[]; doubles?: number[] }[] = [];
    const res = await worker.fetch(
      new Request('https://feeds.publisher.example/rss', { headers: { authorization: 'Bearer t', cookie: 'a=b', accept: 'text/xml' } }),
      envWith({ ANALYTICS: meterInto(points) }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-type')).toBe('text/xml');
    expect(await res.text()).toBe('feed body');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.redirect).toBe('manual');
    expect(sent[0]!.headers.get('authorization')).toBeNull();
    expect(sent[0]!.headers.get('cookie')).toBeNull();
    expect(sent[0]!.headers.get('accept')).toBe('text/xml');
    expect(points).toEqual([{ indexes: ['feeds'], blobs: ['feeds.publisher.example', 'public-read', 'tenant-a'], doubles: [9] }]);
  });

  it.each([
    // Production states no PUBLIC_READ, so its switch is a secret (row 32): unset reads as "off" did.
    ['the switch is unset', { PUBLIC_READ: undefined }, 'https://feeds.publisher.example/rss', 'GET'],
    ['the switch says "off"', { PUBLIC_READ: 'off' }, 'https://feeds.publisher.example/rss', 'GET'],
    ['the version declares none', { OUTBOUND_POLICY: policy({ publicRead: null }) }, 'https://feeds.publisher.example/rss', 'GET'],
    ['it is a POST', {}, 'https://feeds.publisher.example/rss', 'POST'],
    ['it names an address', {}, 'https://203.0.113.7/rss', 'GET'],
    ['it names a private host', {}, 'http://metadata.google.internal/computeMetadata/v1/', 'GET'],
    ['it names a single-label host', {}, 'http://intranet/', 'GET'],
  ])('refuses an undeclared host when %s, and sends nothing', async (_why, over, url, method) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const res = await worker.fetch(
      new Request(url, { method, ...(method === 'POST' ? { body: 'x' } : {}) }),
      envWith(over as Partial<Env>),
    );
    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(internet).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a declared host is still a declared request: a POST to it leaves, credentials and all', async () => {
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (r: Request) => (sent.push(r), new Response('ok')));
    const res = await worker.fetch(
      new Request('https://api.declared.example/x', { method: 'POST', body: 'b', headers: { authorization: 'Bearer t' } }),
      envWith(),
    );
    expect(res.status).toBe(200);
    expect(sent[0]!.headers.get('authorization')).toBe('Bearer t');
  });

  it('refuses a body past the maximum the declaration names, by its length or as it streams', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const points: { blobs: string[]; doubles?: number[] }[] = [];
    const env = envWith({ ANALYTICS: meterInto(points) });

    vi.stubGlobal('fetch', async () => new Response('x'.repeat(17), { headers: { 'content-length': '17' } }));
    const announced = await worker.fetch(new Request('https://files.example/a'), env);
    expect(announced.status).toBe(413);
    expect(announced.headers.get('x-substrat-egress')).toBe('refused');

    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('x'.repeat(10)));
        c.enqueue(new TextEncoder().encode('x'.repeat(10)));
        c.close();
      },
    });
    vi.stubGlobal('fetch', async () => new Response(stream));
    const streamed = await worker.fetch(new Request('https://files.example/b'), env);
    expect(streamed.status).toBe(200);
    await expect(streamed.text()).rejects.toThrow(/16-byte maximum/);

    expect(points.map((p) => [p.blobs[1], p.doubles?.[0]])).toEqual([
      ['capped', 0],
      ['capped', 20],
    ]);
  });

  it('never caps a HEAD or a 304 by the length it announces: no body follows either', async () => {
    const points: { blobs: string[]; doubles?: number[] }[] = [];
    const env = envWith({ ANALYTICS: meterInto(points) });

    vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'content-length': '209715200' } }));
    const head = await worker.fetch(new Request('https://files.example/big', { method: 'HEAD' }), env);
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('209715200');

    vi.stubGlobal('fetch', async () => new Response(null, { status: 304, headers: { 'content-length': '209715200' } }));
    const unchanged = await worker.fetch(new Request('https://files.example/big', { headers: { 'if-none-match': '"v1"' } }), env);
    expect(unchanged.status).toBe(304);

    expect(points.map((p) => [p.blobs[1], p.doubles?.[0]])).toEqual([
      ['public-read', 0],
      ['public-read', 0],
    ]);
  });

  it('follows its redirects itself, whatever the vertical asked for, each hop a read of its own', async () => {
    const b = budgets();
    const sent: Request[] = [];
    const chain: Record<string, () => Response> = {
      'https://feeds.publisher.example/rss': () => new Response('moved', { status: 301, headers: { location: '/v2/rss', 'set-cookie': 'a=1' } }),
      'https://feeds.publisher.example/v2/rss': () => new Response(null, { status: 307, headers: { location: 'https://api.declared.example/feed' } }),
      'https://api.declared.example/feed': () => new Response('<rss/>'),
    };
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const r = new Request(input, init);
      sent.push(r);
      return chain[r.url]!();
    });
    const points: { blobs: string[]; doubles?: number[] }[] = [];
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext;
    const res = await worker.fetch(
      new Request('https://feeds.publisher.example/rss', { redirect: 'manual', headers: { authorization: 'Bearer t' } }),
      envWith({ PUBLIC_READ_BUDGET: b.ns, ANALYTICS: meterInto(points) }),
      ctx,
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<rss/>');
    await Promise.all(waits);
    expect(sent.map((r) => [r.url, r.redirect, r.headers.get('authorization')])).toEqual([
      ['https://feeds.publisher.example/rss', 'manual', null],
      ['https://feeds.publisher.example/v2/rss', 'manual', null],
      // A host the version declares is still a hop of a public read: no credential rides to it.
      ['https://api.declared.example/feed', 'manual', null],
    ]);
    expect(points.map((p) => [...p.blobs.slice(0, 2), p.doubles?.[0] ?? p.blobs[3]])).toEqual([
      ['feeds.publisher.example', 'redirect', 'feeds.publisher.example'],
      ['feeds.publisher.example', 'public-read', 0],
      ['feeds.publisher.example', 'redirect', 'api.declared.example'],
      ['feeds.publisher.example', 'public-read', 0],
      ['api.declared.example', 'public-read', 6],
    ]);
    expect(b.day('tenant-a/feeds')).toMatchObject({ requests: 3, bytes: 6 });
  });

  it.each([
    ['a sixth redirect', 'https://feeds.publisher.example/loop', 6, /at most 5 redirects/],
    ['a hop that is not a public read', 'http://127.0.0.1/', 1, /next hop is not a public read.*address/],
    ['a Location that is no address', 'http://[bad', 1, /not one/],
  ])('refuses %s, sending nothing for it', async (_what, location, requests, detail) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn(async () => new Response(null, { status: 302, headers: { location } }));
    vi.stubGlobal('fetch', internet);
    const points: { blobs: string[] }[] = [];
    const res = await worker.fetch(new Request('https://feeds.publisher.example/loop'), envWith({ ANALYTICS: meterInto(points) }));
    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(await res.text()).toMatch(detail);
    expect(internet).toHaveBeenCalledTimes(requests);
    expect(points.at(-1)?.blobs.slice(0, 2)).toEqual(['feeds.publisher.example', 'refused']);
  });

  it('never injects a credential into a public read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const res = await worker.fetch(
      new Request('https://feeds.publisher.example/rss', { headers: { 'x-substrat-credential': 'acme.token' } }),
      envWith({ CREDENTIAL_INJECTION: 'on' }),
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/public read/);
    expect(internet).not.toHaveBeenCalled();
  });

  it("counts each read and its bytes against the (tenant, app)'s day, and refuses past it with a 429 that says when it opens", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const b = budgets();
    const sent = vi.fn(async () => new Response('0123456789'));
    vi.stubGlobal('fetch', sent);
    const points: { blobs: string[] }[] = [];
    const env = envWith({ PUBLIC_READ_BUDGET: b.ns, PUBLIC_READ_DAILY_REQUESTS: '2', ANALYTICS: meterInto(points) });
    const waits: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext;

    for (let i = 0; i < 2; i++) expect(await (await worker.fetch(new Request('https://feeds.publisher.example/rss'), env, ctx)).text()).toBe('0123456789');
    await Promise.all(waits);
    expect(b.day('tenant-a/feeds')).toMatchObject({ requests: 2, bytes: 20 });

    const refused = await worker.fetch(new Request('https://other.publisher.example/rss'), env, ctx);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(refused.headers.get('x-substrat-egress')).toBe('refused');
    expect(await refused.text()).toMatch(/2 of 2 reads.*00:00 UTC.*substrat\.outbound/);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(points.at(-1)?.blobs.slice(0, 2)).toEqual(['other.publisher.example', 'budget']);
    // Another app of the tenant has a budget of its own.
    expect((await worker.fetch(new Request('https://feeds.publisher.example/rss'), { ...env, OUTBOUND_POLICY: policy({ slug: 'other' }) }, ctx)).status).toBe(200);
  });

  it('refuses every public read, sending nothing, where no budget is bound to count it against', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const points: { blobs: string[] }[] = [];
    const res = await worker.fetch(
      new Request('https://feeds.publisher.example/rss'),
      envWith({ PUBLIC_READ_BUDGET: undefined, ANALYTICS: meterInto(points) }),
    );
    expect(res.status).toBe(503);
    expect(internet).not.toHaveBeenCalled();
    expect(points.map((p) => p.blobs[1])).toEqual(['unbudgeted']);
  });

  it('refuses with its own 503, sending nothing, when the budget answers no verdict, and never meters it as a spent budget', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const answering = (res: () => Response) =>
      ({ idFromName: (n: string) => n, get: () => ({ fetch: async () => res() }) }) as unknown as DurableObjectNamespace;
    for (const res of [
      () => new Response('<html>oops</html>', { status: 500 }),
      () => Response.json({ type: 'about:blank', status: 404 }, { status: 404 }),
      () => Response.json({ ok: false }),
    ]) {
      const points: { blobs: string[] }[] = [];
      const out = await worker.fetch(
        new Request('https://feeds.publisher.example/rss'),
        envWith({ PUBLIC_READ_BUDGET: answering(res), ANALYTICS: meterInto(points) }),
      );
      expect(out.status).toBe(503);
      expect(await out.text()).toMatch(/no verdict/);
      expect(points.map((p) => p.blobs[1])).toEqual(['unbudgeted']);
    }
    expect(internet).not.toHaveBeenCalled();
  });

  it('starts each UTC day from zero, and settles nothing from a day already past', () => {
    const limits = { requests: 1, bytes: 100 };
    const spent: BudgetDay = { day: '2026-12-06', requests: 1, bytes: 100 };
    expect(admitRead(spent, '2026-12-06', limits, 0).ok).toBe(false);
    expect(admitRead(spent, '2026-12-07', limits, 10)).toEqual({ ok: true, used: { day: '2026-12-07', requests: 1, bytes: 10 } });
    expect(recordBytes({ day: '2026-12-07', requests: 1, bytes: 10 }, '2026-12-06', 0, 10)).toEqual({ day: '2026-12-07', requests: 1, bytes: 10 });
  });

  it('reserves each read at its maximum when admitted, so reads running together cannot pass the bytes', () => {
    const limits = { requests: 100, bytes: 100 };
    const first = admitRead(undefined, '2026-12-07', limits, 60);
    expect(first).toEqual({ ok: true, used: { day: '2026-12-07', requests: 1, bytes: 60 } });
    // A second read admitted before the first has recorded anything still sees its reservation.
    expect(admitRead(first.used, '2026-12-07', limits, 60).ok).toBe(false);
    expect(admitRead(first.used, '2026-12-07', limits, 40).used.bytes).toBe(100);
    // The first read carried 25 of its 60: the 35 it did not use is given back, never more than it held.
    expect(recordBytes(first.used, '2026-12-07', 25, 60)?.bytes).toBe(25);
    expect(recordBytes(first.used, '2026-12-07', 90, 60)?.bytes).toBe(60);
    // A version declaring more than the day's bytes reserves (and is cut off at) the day's bytes.
    expect(reservationOf(500, limits)).toBe(100);
  });
});

/** A signed address: whatever follows the host must never be repeated. */
const SIGNED = 'https://files.declared.example/d/a%2Fb?X-Sig=SECRETSIG%2B1&e=2&e=1';
const named = { PUBLIC_READ: 'apps', PUBLIC_READ_APPS: 'other, feeds' } as const;

describe('a public read enabled for named apps (#4880)', () => {
  it.each([
    ['names the app', named, {}, 200],
    ['names another app', { ...named, PUBLIC_READ_APPS: 'feeds-two,my-feeds' }, {}, 403],
    ['names none', { PUBLIC_READ: 'apps' }, {}, 403],
    ['is a list with no switch', { PUBLIC_READ: undefined, PUBLIC_READ_APPS: 'feeds' }, {}, 403],
    ['names an app whose version declares none', named, { publicRead: null }, 403],
    ['faces a dispatch that names no app', { ...named, PUBLIC_READ_APPS: ',' }, { slug: '' }, 403],
  ])('the setting %s', async (_what, setting, over, status) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', internet);
    const env = envWith({ ...setting, OUTBOUND_POLICY: policy(over) });
    expect((await worker.fetch(new Request('https://feeds.publisher.example/rss'), env)).status).toBe(status);
    expect(internet).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it.each([
    ['the first address', 'http://feeds.publisher.example/rss', 0],
    ['a redirect', 'https://feeds.publisher.example/rss', 1],
  ])('is https only: %s over http is refused before it is sent', async (_what, url, sent) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://cdn.publisher.example/rss' } }));
    vi.stubGlobal('fetch', internet);
    const res = await worker.fetch(new Request(url), envWith(named));
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/https on every hop/);
    expect(internet).toHaveBeenCalledTimes(sent);
  });
});

describe('the public-read line (#4880)', () => {
  it('is the only way a declared host is read as one: a plain request to it stays the app\'s own, and is not counted', async () => {
    const b = budgets();
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (r: Request) => (sent.push(r), new Response(null, { status: 302, headers: { location: 'http://elsewhere.example/' } })));
    const res = await worker.fetch(
      new Request('http://api.declared.example/x', { headers: { authorization: 'Bearer t' } }),
      envWith({ ...named, PUBLIC_READ_BUDGET: b.ns }),
    );
    expect([res.status, res.headers.get('location')]).toEqual([302, 'http://elsewhere.example/']);
    expect(sent.map((r) => [r.url, r.headers.get('authorization')])).toEqual([['http://api.declared.example/x', 'Bearer t']]);
    expect(b.day('tenant-a/feeds')).toBeUndefined();
  });

  const line = (url: string, headers: Record<string, string> = {}) => new Request(...publicReadLine(url, { headers }));

  it('reads a host the version declares as a public read: the address exact on the wire, nothing of the platform or the app on it', async () => {
    const b = budgets();
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => (sent.push(new Request(input, init)), new Response('file')));
    const points: { blobs: string[] }[] = [];
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch(
      line(SIGNED, { authorization: 'Bearer t', cookie: 'a=b', 'x-substrat-router-key': 'k', range: 'bytes=0-3' }),
      envWith({ ...named, PUBLIC_READ_BUDGET: b.ns, ANALYTICS: meterInto(points), OUTBOUND_POLICY: policy({ hosts: ['files.declared.example'] }) }),
      { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext,
    );
    expect(await res.text()).toBe('file');
    await Promise.all(waits);
    expect(sent.map((r) => [r.url, r.redirect])).toEqual([[SIGNED, 'manual']]);
    expect(Object.fromEntries(sent[0]!.headers)).toEqual({ 'accept-encoding': 'identity', range: 'bytes=0-3' });
    expect(points.map((p) => p.blobs.slice(0, 2))).toEqual([['files.declared.example', 'public-read']]);
    expect(b.day('tenant-a/feeds')).toMatchObject({ requests: 1, bytes: 4 });
  });

  const asked = (init: RequestInit = {}, target: string | null = SIGNED) =>
    new Request(PUBLIC_READ_LINE_URL, { ...init, headers: { ...(target === null ? {} : { [PUBLIC_READ_URL_HEADER]: target }), ...(init.headers as Record<string, string>) } });
  it.each<[string, Request, Partial<Env>]>([
    ['names no address', asked({}, null), {}],
    ['names no address that parses', asked({}, 'not an address SECRETSIG'), {}],
    ['names one over http', asked({}, SIGNED.replace('https:', 'http:')), {}],
    ['names the platform', asked({}, 'https://app.substrat.net/?SECRETSIG'), { SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net' }],
    ['is a POST', asked({ method: 'POST', body: 'x' }), {}],
    ['asks for a credential', asked({ headers: { 'x-substrat-credential': 'acme.token' } }), { CREDENTIAL_INJECTION: 'on' }],
    ['comes from an app not enabled', asked(), { PUBLIC_READ_APPS: 'other' }],
    ['comes from a version that declares none', asked(), { OUTBOUND_POLICY: policy({ publicRead: null, hosts: ['files.declared.example'] }) }],
    ['comes from a preview', asked(), { OUTBOUND_POLICY: policy({ primary: false }) }],
    ['comes with no policy', asked(), { OUTBOUND_POLICY: undefined }],
  ])('refuses a request that %s, sending nothing and repeating no address', async (_what, request, over) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const points: unknown[] = [];
    const res = await worker.fetch(request, envWith({ ...named, ANALYTICS: meterInto(points), ...over }));
    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(internet).not.toHaveBeenCalled();
    expect((await res.text()) + JSON.stringify([warn.mock.calls, points])).not.toContain('SECRETSIG');
  });

  it.each([
    ['the request fails', async () => { throw new TypeError(`cannot load ${SIGNED}`); }, {}, 502],
    ['the time limit passes', (_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(new Error(SIGNED)))), { PUBLIC_READ_TIMEOUT_MS: '20' }, 504],
    ['a redirect names no address', async () => new Response(null, { status: 302, headers: { location: 'http://[SECRETSIG' } }), {}, 403],
    ['a redirect names a private address', async () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/f?X-Sig=SECRETSIG' } }), {}, 403],
    ['a redirect names an http address', async () => new Response(null, { status: 302, headers: { location: 'http://cdn.publisher.example/f?X-Sig=SECRETSIG' } }), {}, 403],
  ])('when %s, it answers a problem that repeats no address, and the budget holds nothing', async (_what, internet, over, status) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const b = budgets();
    vi.stubGlobal('fetch', internet);
    const points: unknown[] = [];
    const res = await worker.fetch(line(SIGNED), envWith({ ...named, PUBLIC_READ_BUDGET: b.ns, ANALYTICS: meterInto(points), ...over }));
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect((await res.text()) + JSON.stringify([warn.mock.calls, points])).not.toContain('SECRETSIG');
    expect(b.day('tenant-a/feeds')).toMatchObject({ requests: 1, bytes: 0 });
  });

  it("takes the platform's time limit, or a shorter one, never a longer", () => {
    expect([undefined, '', 'x', '-1', '5000', '99999999'].map((v) => publicReadTimeoutMs({ PUBLIC_READ_TIMEOUT_MS: v }))).toEqual([
      ...Array(4).fill(PUBLIC_READ_TIMEOUT_MS), 5000, PUBLIC_READ_TIMEOUT_MS,
    ]);
  });
});
