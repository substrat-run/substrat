import { afterEach, describe, expect, it, vi } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader, type CredentialResolution, type OutsideConnectorEgressCall } from '@substrat-run/contracts';
import relay, { type OutsideConnectorEgressEnv } from '../src/outside-connector-egress.js';

/**
 * The relay in front of an outside connector's release (#2614, RFC §4). Nothing leaves without the
 * control plane's dispatch parameter; with it, only https to a declared host that is none of the
 * platform's, and a credential only for the one connection the parameter names.
 */
const SECRET = 'sk_live_outside_0a1b2c';
const DIGEST = 'a'.repeat(64);
const call: OutsideConnectorEgressCall = {
  provider: 'acme',
  digest: DIGEST,
  vertical: 'todo',
  tenant: 't1',
  connection: '01JZ0000000000000000000CN1',
  hosts: ['api.acme.example'],
};
const granted: CredentialResolution = { ok: true, value: SECRET, binding: { hosts: ['api.acme.example'] }, scheme: { as: 'bearer' } };

function setup(over: Partial<OutsideConnectorEgressEnv> = {}, answer: () => unknown = () => granted) {
  const sent: Request[] = [];
  vi.stubGlobal('fetch', vi.fn(async (request: Request) => (sent.push(request), new Response('ok'))));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const asked: unknown[][] = [];
  const env: OutsideConnectorEgressEnv = {
    OUTSIDE_CONNECTOR: call,
    PLATFORM_BASE_DOMAINS: 'substrat.run,substrat.net',
    CREDENTIALS: { resolve: async (...args: unknown[]) => (asked.push(args), answer()) } as OutsideConnectorEgressEnv['CREDENTIALS'],
    ...over,
  };
  return { env, sent, asked };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the outside connector relay', () => {
  it('sends a declared https request, without the headers the platform owns', async () => {
    const s = setup();
    const res = await relay.fetch(new Request('https://api.acme.example/v1/files', { headers: { 'x-substrat-egress-tenant': 't9', accept: 'application/json' } }), s.env);
    expect(res.status).toBe(200);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.headers.get('x-substrat-egress-tenant')).toBeNull();
    expect(s.sent[0]!.headers.get('accept')).toBe('application/json');
    expect(s.sent[0]!.redirect).toBe('manual');
  });

  it.each([
    ['no parameter', { OUTSIDE_CONNECTOR: undefined }, 'https://api.acme.example/v1', 403],
    ['a malformed parameter', { OUTSIDE_CONNECTOR: { ...call, digest: 'nope' } }, 'https://api.acme.example/v1', 403],
    ['a host the manifest does not declare', {}, 'https://other.example/v1', 403],
    ['plain http', {}, 'http://api.acme.example/v1', 403],
    ['an address literal', { OUTSIDE_CONNECTOR: { ...call, hosts: ['10.0.0.1'] } }, 'https://10.0.0.1/', 403],
    ['the platform', { OUTSIDE_CONNECTOR: { ...call, hosts: ['*.substrat.run'] } }, 'https://console.substrat.run/api', 403],
    ['a metadata service', { OUTSIDE_CONNECTOR: { ...call, hosts: ['metadata.google.internal'] } }, 'https://metadata.google.internal/', 403],
    ['a relay naming no platform domain', { PLATFORM_BASE_DOMAINS: '' }, 'https://api.acme.example/v1', 503],
  ] as const)('refuses %s and sends nothing', async (_name, over, url, status) => {
    const s = setup(over as Partial<OutsideConnectorEgressEnv>);
    const res = await relay.fetch(new Request(url), s.env);
    expect(res.status).toBe(status);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    expect(s.sent).toHaveLength(0);
  });

  it('injects a named credential for the one connection the control plane named, sends the body, and hands back no value', async () => {
    const s = setup();
    const ref = credentialRefHeader({ provider: 'acme', field: 'apiKey' });
    const body = JSON.stringify({ name: 'invoice.pdf' });
    const res = await relay.fetch(new Request('https://api.acme.example/v1', { method: 'POST', body, headers: { [CREDENTIAL_REF_HEADER]: ref } }), s.env);
    expect(res.status).toBe(200);
    expect(s.asked).toEqual([
      [{ outsideConnector: { provider: 'acme', digest: DIGEST }, vertical: 'todo', tenantId: 't1', connectionId: call.connection }, { provider: 'acme', field: 'apiKey' }],
    ]);
    expect(s.sent[0]!.headers.get('authorization')).toBe(`Bearer ${SECRET}`);
    expect(s.sent[0]!.headers.get(CREDENTIAL_REF_HEADER)).toBeNull();
    expect(await s.sent[0]!.text()).toBe(body);
  });

  it('refuses a credential the resolver refuses, naming no value, and sends nothing', async () => {
    const s = setup({}, () => ({ ok: false, status: 409, reason: 'connection moved' }));
    const ref = credentialRefHeader({ provider: 'acme', field: 'apiKey' });
    const res = await relay.fetch(new Request('https://api.acme.example/v1', { headers: { [CREDENTIAL_REF_HEADER]: ref } }), s.env);
    expect(res.status).toBe(409);
    expect(await res.text()).not.toContain(SECRET);
    expect(s.sent).toHaveLength(0);
  });

  it('refuses a credential when no resolver is bound', async () => {
    const s = setup({ CREDENTIALS: undefined });
    const ref = credentialRefHeader({ provider: 'acme', field: 'apiKey' });
    const res = await relay.fetch(new Request('https://api.acme.example/v1', { headers: { [CREDENTIAL_REF_HEADER]: ref } }), s.env);
    expect(res.status).toBe(503);
    expect(s.sent).toHaveLength(0);
  });
});
