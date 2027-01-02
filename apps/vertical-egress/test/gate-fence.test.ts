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
 * The trusted half (D-91): only with the fence's switch on AND the upload's `isolated` mark on a host
 * build this fence's table trusts AND a well-formed platform-written caller the directory confirms is a
 * gated call judged as a dispatch for that caller, with the kind the directory gives. The table is passed
 * in here; the deployed fence reads contracts' own.
 */
describe('the trusted gate path', () => {
  const SECRET = 'sk_live_gated_0a1b2c';
  const REF = credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' });
  const DIGEST = 'a'.repeat(64);
  const trustedBuild = { digest: DIGEST, version: '999.0.0', state: 'trusted' as const };
  const revokedBuild = { ...trustedBuild, state: 'revoked' as const, revoked: { on: '2026-12-24', reason: 'a hole' } };
  const isolated = { ...caller, isolated: true, hostDigest: DIGEST };
  const install = JSON.stringify({ tenant: 't1', scope: 's1' });
  const granted = () => ({ ok: true, value: SECRET, binding: { hosts: ['api.crm.example'], methods: ['GET'], paths: ['/v1'] }, scheme: { as: 'bearer' } });
  type Directory = (ask: { tenantId: string; scopeId: string; app: string }) => Promise<{ state: string; primary: boolean }>;
  const confirms: Directory = async () => ({ state: 'ok', primary: true });
  function trusted(over: Partial<Env> = {}, directory: Directory | null = confirms) {
    const asked: unknown[][] = [];
    const looked: unknown[] = [];
    const PEER_CALLS = { invoke: async () => ({}), ...(directory ? { gatedCaller: async (ask: never) => (looked.push(ask), directory(ask)) } : {}) };
    const s = setup({ GATED_FENCE: 'on', PEER_CALLS, CREDENTIALS: { resolve: async (...args: unknown[]) => (asked.push(args), granted()) }, ...over } as Partial<Env>);
    return { ...s, asked, looked };
  }
  const gated = (url: string, headers: Record<string, string>, method = 'GET') => new Request(url, { method, headers });
  const TRUST = { builds: [trustedBuild] };

  it('injects for the caller the directory confirms, at a declared host its binding admits, and strips both headers', async () => {
    const s = trusted();

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', { [CREDENTIAL_REF_HEADER]: REF, [GATED_CALLER_HEADER]: install }), isolated, s.env, undefined, TRUST);

    expect(res.status).toBe(200);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(s.sent[0]!.headers.has(CREDENTIAL_REF_HEADER)).toBe(false);
    expect(s.sent[0]!.headers.has(GATED_CALLER_HEADER)).toBe(false);
    expect(s.looked).toEqual([{ tenantId: 't1', scopeId: 's1', app: 'acme' }]);
    expect(s.asked[0]![0]).toEqual({ vertical: 'acme', tenantId: 't1', scopeId: 's1' });
  });

  it.each([
    ['the switch off', { GATED_FENCE: undefined }, isolated, install, TRUST, confirms],
    ['no isolated mark on the upload', {}, caller, install, TRUST, confirms],
    ['isolated: a string, not true', {}, { ...isolated, isolated: 'true' }, install, TRUST, confirms],
    ['an isolated mark with no host digest', {}, { ...caller, isolated: true }, install, TRUST, confirms],
    ['a host build this fence does not know', {}, isolated, install, { builds: [] }, confirms],
    ['a host build this fence revoked', {}, isolated, install, { builds: [revokedBuild] }, confirms],
    ['a host build older than the gate takes', {}, isolated, install, { builds: [{ ...trustedBuild, version: '0.312.0' }] }, confirms],
    ['no caller header', {}, isolated, null, TRUST, confirms],
    ['a caller header that is not JSON', {}, isolated, 'tenant=t1', TRUST, confirms],
    ['a caller header with a key besides the two', {}, isolated, JSON.stringify({ tenant: 't1', scope: 's1', primary: true }), TRUST, confirms],
    ['a version that declared no hosts', {}, { ...isolated, hosts: null }, install, TRUST, confirms],
    ['a scope the directory does not know as that tenant\'s and app\'s', {}, isolated, install, TRUST, async () => ({ state: 'unknown', primary: false })],
    ['a scope the directory says is not active', {}, isolated, install, TRUST, async () => ({ state: 'inactive', primary: false })],
    ['a directory that cannot be asked', {}, isolated, install, TRUST, async () => { throw new Error('down'); }],
    ['a router with no directory read', {}, isolated, install, TRUST, null],
  ] as const)('refuses with %s, sends nothing and asks no resolver', async (_name, over, props, header, trust, directory) => {
    const s = trusted(over as Partial<Env>, directory as Directory | null);
    const headers: Record<string, string> = { [CREDENTIAL_REF_HEADER]: REF };
    if (header !== null) headers[GATED_CALLER_HEADER] = header;

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', headers), props, s.env, undefined, trust);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(await res.text()).not.toContain(SECRET);
  });

  it('takes the kind from the directory, never the call: a copy it names is inert, and its credential is never resolved', async () => {
    const s = trusted({}, async () => ({ state: 'ok', primary: false }));

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', { [CREDENTIAL_REF_HEADER]: REF, [GATED_CALLER_HEADER]: install }), isolated, s.env, undefined, TRUST);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(s.points.map((p) => p.blobs[1])).toEqual(['inert']);
  });

  it('refuses a revoked build’s calls as refused, not as a copy’s, and asks the directory nothing', async () => {
    const s = trusted();

    const res = await fenceGatedCall(gated('https://api.crm.example/v1/contacts', { [GATED_CALLER_HEADER]: install }), isolated, s.env, undefined, { builds: [revokedBuild] });

    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(s.points.map((p) => p.blobs[1])).toEqual(['refused']);
    expect(s.looked).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it.each([
    ['the platform', 'https://console.substrat.net/api'],
    ['an internal line', 'https://peer.substrat.internal/x'],
    ['an undeclared host', 'https://elsewhere.example/'],
  ])('refuses a call to %s, sends nothing and asks no resolver', async (_name, url) => {
    const s = trusted();

    const res = await fenceGatedCall(gated(url, { [CREDENTIAL_REF_HEADER]: REF, [GATED_CALLER_HEADER]: install }), isolated, s.env, undefined, TRUST);

    expect(res.status).toBe(403);
    expect(s.sent).toEqual([]);
    expect(s.asked).toEqual([]);
  });
});
