import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';
import { fenceGatedCall, type Env } from '../src/worker.js';

/**
 * The fence's end of a call the egress gate admitted (D-91). The gate's caller is the upload's props
 * alone, with no tenant, no scope and no word on whether the scope is the install, so the fence sends
 * only a read to a declared third-party https host, and refuses everything else before anything leaves.
 */
const caller = { app: 'acme', version: '01VERSION', hosts: ['api.crm.example'] };

function setup(over: Partial<Env> = {}) {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => (sent.push(request), new Response('ok', { status: 200 }))));
  const asked: unknown[] = [];
  const points: { indexes: string[]; blobs: string[] }[] = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const env: Env = {
    ROUTER: { fetch: vi.fn(async () => new Response('routed')) } as unknown as Fetcher,
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    PLATFORM_CP_URL: 'https://console.substrat.net',
    SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net',
    CREDENTIAL_INJECTION: 'on',
    CREDENTIALS: { resolve: async (...args: unknown[]) => (asked.push(args), { ok: false, status: 403, detail: 'no' }) },
    ANALYTICS: { writeDataPoint: (p: unknown) => void points.push(p as never) } as unknown as AnalyticsEngineDataset,
    ...over,
  } as Env;
  return { env, sent, asked, points };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a call through the egress gate, at the fence', () => {
  it('sends a read to a declared https host without following a redirect, metered against the app and no tenant', async () => {
    const s = setup();

    const res = await fenceGatedCall(new Request('https://api.crm.example/v1/contacts'), caller, s.env);

    expect(res.status).toBe(200);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.redirect).toBe('manual');
    expect(s.points).toEqual([{ indexes: ['acme'], blobs: ['api.crm.example', 'allowed', ''] }]);
  });

  it.each([
    ['a credential reference, with injection on', 'https://api.crm.example/v1', 'GET', { [CREDENTIAL_REF_HEADER]: credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' }) }, 'credential'],
    ['a write', 'https://api.crm.example/v1', 'POST', {}, 'refused'],
    ['an undeclared host', 'https://elsewhere.example/', 'GET', {}, 'refused'],
    ['plain http to a declared host', 'http://api.crm.example/', 'GET', {}, 'refused'],
    ['the relay', 'https://console.substrat.net/internal', 'GET', {}, 'refused'],
    ['a platform domain', 'https://x.substrat.net/', 'GET', {}, 'refused'],
    ['the peer line', 'https://peer.substrat.internal/x', 'GET', {}, 'refused'],
  ])('refuses %s and sends nothing', async (_name, url, method, headers, verdict) => {
    const s = setup();

    const res = await fenceGatedCall(new Request(url, { method, headers }), { ...caller, hosts: [...caller.hosts, 'console.substrat.net', 'x.substrat.net', 'peer.substrat.internal'] }, s.env);

    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(s.points.map((p) => p.blobs[1])).toEqual([verdict]);
  });

  it.each([
    ['no props', undefined],
    ['props with no app', { version: 'v', hosts: [] }],
    ['a version that declares no outbound surface', { app: 'acme', version: 'v', hosts: null }],
  ])('refuses a call with %s', async (_name, props) => {
    const s = setup();

    const res = await fenceGatedCall(new Request('https://api.crm.example/'), props, s.env);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
  });
});
