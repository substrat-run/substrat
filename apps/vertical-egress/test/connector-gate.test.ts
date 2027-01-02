import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env, OutboundPolicy } from '../src/worker.js';

vi.mock('cloudflare:workers', () => ({ WorkerEntrypoint: class {}, DurableObject: class {} }));
const { gateConnectorCall } = await import('../src/connector-gate.js');
const { default: fence } = await import('../src/worker.js');

/**
 * The gate in front of an app's own connector code (D-91), for a release on the platform's host: which calls it
 * takes, and what it refuses before the fence. The whole path, its key put in, is demos/tock's gate.test.ts.
 */
const DIGEST = 'a'.repeat(64);
const build = { digest: DIGEST, version: '999.0.0', state: 'trusted' as const };
const release = { digest: DIGEST, egressPolicy: null };

function setup(over: Partial<OutboundPolicy> = {}, env: Partial<Env> = {}, builds: unknown[] = [build]) {
  const sent: string[] = [];
  const headers: Headers[] = [];
  vi.stubGlobal('fetch', vi.fn(async (r: Request) => (sent.push(r.url), headers.push(r.headers), new Response('ok'))));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const policy: OutboundPolicy = { slug: 'acme', tenant: 'T1', hosts: ['api.crm.example'], scope: 'S1', primary: true, hostRelease: release, ...over };
  const e = { PLATFORM_BASE_DOMAINS: 'substrat.run', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net', GATED_FENCE: 'on', OUTBOUND_POLICY: policy, ...env } as unknown as Env;
  return { sent, headers, env: e, ask: (url: string, headers: Record<string, string> = {}) => gateConnectorCall(new Request(url, { headers }), e, undefined, { builds: builds as never }) };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the gate's rate limit", () => {
  const counted = (limit: (key: string) => Promise<{ success: boolean }>, over: Partial<OutboundPolicy> = {}) => {
    const keys: string[] = [];
    return { keys, ...setup(over, { EGRESS_RATE: { limit: ({ key }: { key: string }) => (keys.push(key), limit(key)) } } as never) };
  };

  it('counts a call every rule admitted, by team, app and the host\'s canonical name, and no refused one', async () => {
    const s = counted(async () => ({ success: true }));
    expect((await s.ask('https://elsewhere.example/'))!.status).toBe(403);
    expect(s.keys).toEqual([]);
    for (const url of ['https://API.crm.example/a', 'https://api.crm.example./b']) await s.ask(url);
    expect(s.keys).toEqual(['T1/acme/api.crm.example', 'T1/acme/api.crm.example']);
  });

  it("refuses a spent one 429 in the platform's name, saying when to try again, with nothing sent", async () => {
    const s = counted(async () => ({ success: false }));
    const res = (await s.ask('https://api.crm.example/'))!;
    expect([res.status, res.headers.get('retry-after'), res.headers.get('x-substrat-egress')]).toEqual([429, '60', 'refused']);
    expect(await res.json()).toMatchObject({ code: 'rate_limited', verdict: 'rate-limited', detail: expect.stringContaining('api.crm.example') });
    expect(s.sent).toEqual([]);
  });

  it('lets a call through when the counter itself fails, and logs it as an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = counted(async () => { throw new Error('away'); });
    expect((await s.ask('https://api.crm.example/'))!.status).toBe(200);
    const logged = (to: typeof console.log) => vi.mocked(to).mock.calls.map(([l]) => (JSON.parse(l as string) as { verdict: string }).verdict);
    expect([logged(console.error), logged(console.log)]).toEqual([['rate-limit-unavailable'], ['allowed']]);
  });
});

describe("the gate on a connector's call", () => {
  it.each<[string, Parameters<typeof setup>]>([
    ["a dispatch the router did not mark: an app's own script, or no connector call", [{ hostRelease: undefined }]],
    ['the switch off', [{}, { GATED_FENCE: 'off' } as never]],
  ])('leaves to the fence alone %s', (_, args) => {
    expect(setup(...args).ask('https://api.crm.example/')).toBeNull();
  });

  it.each<[string, Parameters<typeof setup>, string, string | undefined]>([
    ['a host older than the gate takes', [{}, {}, [{ ...build, version: '0.312.0' }]], 'https://api.crm.example/', undefined],
    ['a build this deployment has no row for', [{}, {}, []], 'https://api.crm.example/', undefined],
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

  it("refuses what the platform's host says must be gated and has no record for, while the gate is on, and never passes the word on", async () => {
    const must = { 'x-substrat-egress-must-gate': '1' };
    const none = setup({ hostRelease: undefined });
    const refused = (await none.ask('https://api.crm.example/', must))!;
    expect([refused.status, refused.headers.get('x-substrat-egress'), none.sent]).toEqual([403, 'refused', []]);
    expect(setup({ hostRelease: undefined }, { GATED_FENCE: 'off' } as never).ask('https://api.crm.example/', must)).toBeNull();
    for (const ask of [(r: Request, s: ReturnType<typeof setup>) => s.ask(r.url, must)!, (r: Request, s: ReturnType<typeof setup>) => fence.fetch(r, s.env)]) {
      const s = setup();
      expect((await ask(new Request('https://api.crm.example/', { headers: must }), s)).status).toBe(200);
      expect(s.headers[0]!.has('x-substrat-egress-must-gate')).toBe(false);
    }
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
