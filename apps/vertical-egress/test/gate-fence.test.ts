import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';
import { fenceGatedCall, type Env } from '../src/worker.js';

/**
 * The fence's end of a call the egress gate admitted (D-91). The gate's caller is the upload's props
 * alone, which cannot tell the install from a preview or fork served by the same script, so the fence
 * answers every such call as a copy's (#2005): nothing is sent, reads to a declared host included.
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
  it.each([
    ['a read to a declared host', 'https://api.crm.example/v1/contacts', 'GET', {}, 'inert'],
    ['a write to a declared host', 'https://api.crm.example/v1', 'POST', {}, 'inert'],
    ['an undeclared host', 'https://elsewhere.example/', 'GET', {}, 'inert'],
    ['a credential reference, with injection on', 'https://api.crm.example/v1', 'GET', { [CREDENTIAL_REF_HEADER]: credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' }) }, 'credential'],
  ])('refuses %s as a copy would be, sends nothing and asks no resolver', async (_name, url, method, headers, verdict) => {
    const s = setup();

    const res = await fenceGatedCall(new Request(url, { method, headers }), caller, s.env);

    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(s.points.map((p) => p.blobs)).toEqual([[new URL(url).hostname, verdict, '']]);
    expect(s.points[0]!.indexes).toEqual(['acme']);
  });

  it.each([
    ['no props', undefined],
    ['props with no app', { version: 'v', hosts: [] }],
  ])('refuses a call with %s', async (_name, props) => {
    const s = setup();

    const res = await fenceGatedCall(new Request('https://api.crm.example/'), props, s.env);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
  });
});
