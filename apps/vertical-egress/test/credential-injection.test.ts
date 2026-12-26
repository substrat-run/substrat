import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader, type CredentialResolution } from '@substrat-run/contracts';
import worker, { type Env, type OutboundPolicy } from '../src/worker.js';

/**
 * Credential injection in the fence (#3476). Off by default, and off must be the old path to the
 * byte; on, a credential is added only to a declared third-party host its binding admits, and every
 * other outcome sends nothing and shows no value — not in the refusal, the log line or the meter.
 */
const SECRET = 'sk_live_9f8e7d6c5b4a';
const REF = credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' });

const policy: OutboundPolicy = { slug: 'acme', tenant: 't1', scope: 's1', hosts: ['api.crm.example', 'other.example'] };

const granted = (over: Partial<Extract<CredentialResolution, { ok: true }>> = {}): CredentialResolution => ({
  ok: true,
  value: SECRET,
  binding: { hosts: ['api.crm.example'], methods: ['GET', 'POST'], paths: ['/v1'] },
  scheme: { as: 'bearer' },
  ...over,
});

function setup(over: Partial<Env> = {}, answer: () => unknown = () => granted()) {
  const sent: Request[] = [];
  const internet = vi.fn(async (request: Request) => (sent.push(request), new Response('ok', { status: 200 })));
  vi.stubGlobal('fetch', internet);
  const asked: unknown[][] = [];
  const points: unknown[] = [];
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const routed = vi.fn(async () => new Response('routed'));
  const env: Env = {
    ROUTER: { fetch: routed } as unknown as Fetcher,
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    PLATFORM_CP_URL: 'https://console.substrat.net',
    OUTBOUND_POLICY: policy,
    CREDENTIAL_INJECTION: 'on',
    CREDENTIALS: { resolve: async (...args: unknown[]) => (asked.push(args), answer()) },
    ANALYTICS: { writeDataPoint: (p: unknown) => void points.push(p) } as unknown as AnalyticsEngineDataset,
    ...over,
  };
  const verdicts = () => points.map((p) => (p as { blobs: string[] }).blobs[1]);
  return { env, sent, internet, routed, asked, verdicts, warn };
}

const call = (url: string, env: Env, init: RequestInit = {}) =>
  worker.fetch(new Request(url, { ...init, headers: { [CREDENTIAL_REF_HEADER]: REF, ...(init.headers as Record<string, string>) } }), env);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('credential injection in the fence', () => {
  it.each([
    ['absent', undefined],
    ['anything but on', 'true'],
  ])('with the switch %s, sends the request as it came and asks no resolver', async (_name, value) => {
    const s = setup({ CREDENTIAL_INJECTION: value });

    const res = await call('https://api.crm.example/v1/contacts', s.env, { headers: { authorization: 'Bearer own' } });

    expect(res.status).toBe(200);
    expect(s.asked).toEqual([]);
    expect(s.sent[0]!.headers.get(CREDENTIAL_REF_HEADER)).toBe(REF);
    expect(s.sent[0]!.headers.get('authorization')).toBe('Bearer own');
    expect(s.verdicts()).toEqual(['allowed']);
  });

  it('resolves with the dispatch caller, replaces the reference with the value, and sends without following', async () => {
    const s = setup();

    const res = await call('https://API.crm.example/v1/contacts', s.env, {
      method: 'POST',
      body: '{}',
      headers: { authorization: 'Bearer app-supplied', 'x-substrat-tenant': 't2' },
    });

    expect(res.status).toBe(200);
    expect(s.asked).toEqual([[{ vertical: 'acme', tenantId: 't1', scopeId: 's1' }, { provider: 'acme.crm', field: 'apiKey' }]]);
    const out = s.sent[0]!;
    expect(out.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(out.headers.has(CREDENTIAL_REF_HEADER)).toBe(false);
    expect(out.redirect).toBe('manual');
    expect(await out.text()).toBe('{}');
    expect(s.verdicts()).toEqual(['injected']);
    expect(s.warn).not.toHaveBeenCalled();
  });

  it('asks as the one connection or the sealed typed credential a connection-level call was dispatched for, and as the scope whenever there is one', async () => {
    const s = setup({ OUTBOUND_POLICY: { ...policy, scope: '', connection: 'c1' } });
    expect((await call('https://api.crm.example/v1/me', s.env)).status).toBe(200);
    expect(s.asked[0]![0]).toEqual({ vertical: 'acme', tenantId: 't1', connectionId: 'c1' });
    expect(s.sent[0]!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);

    const trial = setup({ OUTBOUND_POLICY: { ...policy, scope: '', candidate: 'sealed' } });
    expect((await call('https://api.crm.example/v1/me', trial.env)).status).toBe(200);
    expect(trial.asked[0]![0]).toEqual({ vertical: 'acme', tenantId: 't1', candidate: 'sealed' });

    const both = setup({ OUTBOUND_POLICY: { ...policy, connection: 'c1', candidate: 'sealed' } });
    await call('https://api.crm.example/v1/me', both.env);
    expect(both.asked[0]![0]).toEqual({ vertical: 'acme', tenantId: 't1', scopeId: 's1' });
  });

  it.each(['/v1/contacts;v=0002', '/v1/groups/team%2Fsales', '/v1/files/100%25', '/v1/contacts/'])('sends %s, which stays inside the binding in its normal form, with the value', async (path) => {
    const s = setup();

    const res = await call(`https://api.crm.example${path}`, s.env);

    expect(res.status).toBe(200);
    expect(s.sent[0]!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
  });

  it('writes a declared header scheme into that header alone', async () => {
    const s = setup({}, () => granted({ scheme: { as: 'header', name: 'x-api-key' } }));

    await call('https://api.crm.example/v1/contacts', s.env);

    expect(s.sent[0]!.headers.get('x-api-key')).toBe(SECRET);
    expect(s.sent[0]!.headers.has('authorization')).toBe(false);
  });

  it.each([
    ['another declared host', 'https://other.example/v1/x', {}, 403, true],
    ['a path outside the binding', 'https://api.crm.example/admin', {}, 403, true],
    ['a method outside the binding', 'https://api.crm.example/v1/x', { method: 'DELETE' }, 403, true],
    ['plain http to the bound host', 'http://api.crm.example/v1/contacts', {}, 403, false],
    ['a platform host', 'https://acme-t1.substrat.run/api', {}, 403, false],
    ['the relay', 'https://console.substrat.net/internal/email/send', {}, 403, false],
    ['an undeclared host', 'https://evil.example.net/v1', {}, 403, false],
    ['a path whose encoded slash leaves the binding', 'https://api.crm.example/v1/..%2fadmin', {}, 403, true],
    ['a path whose encoded backslash leaves the binding', 'https://api.crm.example/v1/x%5C..%5C..%5Cadmin', {}, 403, true],
    ['a path whose twice-escaped dot segment leaves the binding', 'https://api.crm.example/v1/%252e%252e/admin', {}, 403, true],
    ["a path whose parameter on a dot segment leaves the binding", 'https://api.crm.example/v1/..;/admin', {}, 403, true],
    ['a path with an escape that does not decode', 'https://api.crm.example/v1/%E0%A4%A', {}, 403, true],
  ])('refuses %s and sends nothing', async (_name, url, init, status, resolved) => {
    const s = setup();

    const res = await call(url, s.env, init);

    expect(res.status).toBe(status);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(s.internet).not.toHaveBeenCalled();
    expect(s.routed).not.toHaveBeenCalled();
    expect(s.asked.length > 0).toBe(resolved);
    expect(await res.text()).not.toContain(SECRET);
    expect(JSON.stringify(s.warn.mock.calls)).not.toContain(SECRET);
  });

  it.each([
    ['no resolver bound', { CREDENTIALS: undefined }, () => granted(), 503],
    ['a resolver that throws with the value in its message', {}, () => { throw new Error(`open failed: ${SECRET}`); }, 503],
    ['a resolver answer that does not parse', {}, () => ({ ok: true, value: SECRET }), 503],
    ['a resolver refusal', {}, () => ({ ok: false, status: 404, reason: 'no live acme.crm connection for this app' }), 404],
    ['a version with no declared surface', { OUTBOUND_POLICY: { ...policy, hosts: null } }, () => granted(), 403],
    ['a dispatch with no scope', { OUTBOUND_POLICY: { ...policy, scope: undefined } }, () => granted(), 403],
    ['a preview scope', { OUTBOUND_POLICY: { ...policy, primary: false } }, () => granted(), 403],
  ])('refuses on %s, sends nothing and shows no value', async (_name, over, answer, status) => {
    const s = setup(over as Partial<Env>, answer);

    const res = await call('https://api.crm.example/v1/contacts', s.env);

    expect(res.status).toBe(status);
    expect(s.internet).not.toHaveBeenCalled();
    const body = await res.text();
    expect(body).not.toContain(SECRET);
    expect(JSON.stringify(s.warn.mock.calls)).not.toContain(SECRET);
  });

  it('refuses a reference that names a tenant before asking the resolver', async () => {
    const s = setup();

    const res = await worker.fetch(
      new Request('https://api.crm.example/v1/contacts', {
        headers: { [CREDENTIAL_REF_HEADER]: JSON.stringify({ provider: 'acme.crm', field: 'apiKey', tenantId: 't2' }) },
      }),
      s.env,
    );

    expect(res.status).toBe(400);
    expect(s.asked).toEqual([]);
    expect(s.internet).not.toHaveBeenCalled();
  });
});
