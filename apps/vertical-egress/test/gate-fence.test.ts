import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';
import { GATED_CALLER_HEADER } from '../src/gated-caller.js';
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

/**
 * The trusted half (D-91): only with the fence's switch on AND the upload's `isolated` mark AND a
 * well-formed platform-written caller is a gated call judged as a dispatch for that caller. No
 * uploader sets the mark yet; these hold what it unlocks once one does, and that nothing else does.
 */
describe('the trusted gate path', () => {
  const SECRET = 'sk_live_gated_0a1b2c';
  const REF = credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' });
  const isolated = { ...caller, isolated: true };
  const install = JSON.stringify({ tenant: 't1', scope: 's1', primary: true });
  const granted = () => ({ ok: true, value: SECRET, binding: { hosts: ['api.crm.example'], methods: ['GET'], paths: ['/v1'] }, scheme: { as: 'bearer' } });

  function trusted(over: Partial<Env> = {}) {
    const asked: unknown[][] = [];
    const s = setup({ GATED_FENCE: 'on', CREDENTIALS: { resolve: async (...args: unknown[]) => (asked.push(args), granted()) }, ...over } as Partial<Env>);
    return { ...s, asked };
  }
  const gated = (url: string, headers: Record<string, string>, method = 'GET') => new Request(url, { method, headers });

  it('injects for the caller a platform exit wrote, at a declared host its binding admits, and strips both headers', async () => {
    const s = trusted();

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', { [CREDENTIAL_REF_HEADER]: REF, [GATED_CALLER_HEADER]: install }), isolated, s.env);

    expect(res.status).toBe(200);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(s.sent[0]!.headers.has(CREDENTIAL_REF_HEADER)).toBe(false);
    expect(s.sent[0]!.headers.has(GATED_CALLER_HEADER)).toBe(false);
    expect(s.asked[0]![0]).toEqual({ vertical: 'acme', tenantId: 't1', scopeId: 's1' });
  });

  it.each([
    ['the switch off', { GATED_FENCE: undefined }, isolated, install],
    ['no isolated mark on the upload', {}, caller, install],
    ['isolated: a string, not true', {}, { ...caller, isolated: 'true' }, install],
    ['no caller header', {}, isolated, null],
    ['a caller header that is not JSON', {}, isolated, 'tenant=t1'],
    ['a caller header with a key besides the three', {}, isolated, JSON.stringify({ tenant: 't1', scope: 's1', primary: true, role: 'owner' })],
    ['a caller header without primary', {}, isolated, JSON.stringify({ tenant: 't1', scope: 's1' })],
    ['a copy (primary false)', {}, isolated, JSON.stringify({ tenant: 't1', scope: 's1', primary: false })],
    ['a version that declared no hosts', {}, { ...isolated, hosts: null }, install],
  ])('refuses with %s, sends nothing and asks no resolver', async (_name, over, props, header) => {
    const s = trusted(over as Partial<Env>);
    const headers: Record<string, string> = { [CREDENTIAL_REF_HEADER]: REF };
    if (header !== null) headers[GATED_CALLER_HEADER] = header;

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', headers), props, s.env);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(await res.text()).not.toContain(SECRET);
  });

  it.each([
    ['the platform', 'https://console.substrat.net/api'],
    ['an internal line', 'https://peer.substrat.internal/x'],
    ['an undeclared host', 'https://elsewhere.example/'],
  ])('refuses a call to %s, sends nothing and asks no resolver', async (_name, url) => {
    const s = trusted();

    const res = await fenceGatedCall(gated(url, { [CREDENTIAL_REF_HEADER]: REF, [GATED_CALLER_HEADER]: install }), isolated, s.env);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
  });

  it('strips a caller header on the closed path too', async () => {
    const s = trusted({ GATED_FENCE: undefined } as Partial<Env>);

    const res = await fenceGatedCall(gated('https://api.crm.example/v1', { [GATED_CALLER_HEADER]: install }), caller, s.env);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
  });
});
