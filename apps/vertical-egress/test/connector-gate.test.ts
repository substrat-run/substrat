import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env, OutboundPolicy } from '../src/worker.js';

vi.mock('cloudflare:workers', () => ({ WorkerEntrypoint: class {}, DurableObject: class {} }));
const { gateConnectorCall } = await import('../src/connector-gate.js');

/**
 * The gate in front of an app's own connector code (D-91), for a release on the platform's host: which calls it
 * takes, and what it refuses before the fence. The whole path, its key put in, is demos/tock's gate.test.ts.
 */
const DIGEST = 'a'.repeat(64);
const build = { digest: DIGEST, version: '0.1.0', state: 'trusted' as const };
const release = { digest: DIGEST, egressPolicy: null };

function setup(over: Partial<OutboundPolicy> = {}, env: Partial<Env> = {}, builds: unknown[] = [build]) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (r: Request) => (sent.push(r.url), new Response('ok'))));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const policy: OutboundPolicy = { slug: 'acme', tenant: 'T1', hosts: ['api.crm.example'], scope: 'S1', primary: true, hostRelease: release, ...over };
  const e = { PLATFORM_BASE_DOMAINS: 'substrat.run', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net', GATED_FENCE: 'on', OUTBOUND_POLICY: policy, ...env } as unknown as Env;
  return { sent, ask: (url: string) => gateConnectorCall(new Request(url), e, undefined, { builds: builds as never }) };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the gate on a connector's call", () => {
  it.each<[string, Parameters<typeof setup>]>([
    ["a dispatch the router did not mark: an app's own script, or no connector call", [{ hostRelease: undefined }]],
    ['the switch off', [{}, { GATED_FENCE: 'off' } as never]],
    ['a build this deployment has no row for', [{}, {}, []]],
  ])('leaves to the fence alone %s', (_, args) => {
    expect(setup(...args).ask('https://api.crm.example/')).toBeNull();
  });

  it.each<[string, Parameters<typeof setup>, string, string | undefined]>([
    ['a mark without its policy', [{ hostRelease: { digest: release.digest } as never }], 'https://api.crm.example/', 'tenant-policy-unavailable'],
    ['a revoked build', [{}, {}, [{ ...build, state: 'revoked', revoked: { on: '2027-01-01', reason: 'a hole' } }]], 'https://api.crm.example/', undefined],
    ['a list that could not be read', [{ hostRelease: { ...release, egressPolicy: 'unreadable' } }], 'https://api.crm.example/', 'tenant-policy-unavailable'],
    ["a host the team's list refuses", [{ hostRelease: { ...release, egressPolicy: { deny: ['api.crm.example'] } } }], 'https://api.crm.example/', 'tenant-denied'],
    ["the platform's own line to another app, declared or not", [{ hosts: ['peer.substrat.internal'] }], 'https://peer.substrat.internal/', 'platform-denied'],
    ["the platform's own line to a scope store", [{ hosts: ['store.substrat.internal'] }], 'https://store.substrat.internal/', 'platform-denied'],
    ["a platform host the version declares", [{ hosts: ['desk.substrat.run'] }], 'https://desk.substrat.run/', 'platform-denied'],
    ['every host of a call answered from a recording', [{ hosts: [] }], 'https://api.crm.example/', 'undeclared'],
  ])("refuses %s, in the platform's name, and sends nothing", async (_, args, url, verdict) => {
    const s = setup(...args);
    const res = (await s.ask(url))!;
    expect(res.status).toBe(403);
    expect(res.headers.get('x-substrat-egress')).toBe('refused');
    const body = (await res.json()) as { verdict?: string; host: string };
    expect([body.verdict, body.host]).toEqual([verdict, new URL(url).hostname]);
    expect(s.sent).toEqual([]);
  });

  it('sends to a declared host, and to the address this connection named, which the team can still refuse', async () => {
    const typed = { connectionHost: 'files.customer.example' };
    const s = setup(typed);
    for (const url of ['https://api.crm.example/', 'https://files.customer.example/']) expect((await s.ask(url))!.status).toBe(200);
    expect(s.sent).toHaveLength(2);
    const denied = setup({ ...typed, hostRelease: { ...release, egressPolicy: { deny: ['files.customer.example'] } } });
    expect((await denied.ask('https://files.customer.example/'))!.status).toBe(403);
    expect(denied.sent).toEqual([]);
  });
});
