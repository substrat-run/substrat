import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env, type OutboundPolicy } from '../src/worker.js';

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

const envWith = (over: Partial<Env> = {}): Env => ({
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
    ['the switch is off', { PUBLIC_READ: undefined }, 'https://feeds.publisher.example/rss', 'GET'],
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

  it('hands a redirect back unfollowed, so the next hop is judged on its own', async () => {
    const points: { blobs: string[] }[] = [];
    vi.stubGlobal('fetch', async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }));
    const res = await worker.fetch(new Request('https://feeds.publisher.example/rss'), envWith({ ANALYTICS: meterInto(points) }));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://127.0.0.1/');
    expect(points.map((p) => p.blobs.slice(1))).toEqual([['redirect', 'tenant-a', '127.0.0.1'], ['public-read', 'tenant-a']]);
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
});
