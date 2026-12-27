import { expect, it, vi } from 'vitest';
import { AppSupervisor, RegionEgress } from '../src/region.js';
import { bindingRefusesRanges, clusterAddressesOf, egressAllowOf, egressRefusal, isPublicAddress } from '../src/region-egress.js';

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(readonly ctx: unknown, readonly env: unknown) {}
  },
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState, readonly env: unknown) {}
  },
}));

const props = { app: 'todo', tenant: 'team-a', hosts: ['models.example.com', 'files.example.com'], allow: egressAllowOf(' Models.Example.com ,other.example.com') };
// A network service that refuses an address as workerd's does (every IP literal here), and hands a name to the test.
const net = (fetchImpl: (r: Request) => Promise<Response>) => ({
  fetch: (input: Request | string) => {
    const request = new Request(input);
    return /^\[|^\d+\.\d+\.\d+\.\d+$/.test(new URL(request.url).hostname)
      ? Promise.reject(new Error(`Network connection failed: connecting to ${new URL(request.url).hostname}:1 is not allowed`))
      : fetchImpl(request);
  },
});
const entry = (fetchImpl: (r: Request) => Promise<Response>) => new RegionEgress({ props } as never, { EGRESS_NET: net(fetchImpl) as never, REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' });

it.each([
  ['https://models.example.com/v1/chat?q=1', null],
  ['https://MODELS.example.com./v1', null],
  ['http://models.example.com/', 'only https'],
  ['https://models.example.com:8443/', 'standard port'],
  ['https://user:pw@models.example.com/', 'credentials'],
  ['https://files.example.com/', 'not allowed in this region'], // declared, but the region does not list it
  ['https://other.example.com/', 'not declared'], // the region lists it, the app does not declare it
  ['https://127.0.0.1/', 'address'],
  ['https://2130706433/', 'address'],
  ['https://[::1]/', 'address'],
  ['https://[::ffff:169.254.169.254]/', 'address'],
  ['https://169.254.169.254/', 'address'],
])('a call to %s: %s', (url, refused) => {
  const verdict = egressRefusal(new URL(url), props);
  if (refused === null) expect(verdict).toBeNull();
  else expect(verdict).toContain(refused);
});

it('a region that lists nothing, or an app that declares nothing, reaches nothing', () => {
  expect(egressRefusal(new URL('https://models.example.com/'), { hosts: props.hosts, allow: [] })).not.toBeNull();
  expect(egressRefusal(new URL('https://models.example.com/'), { hosts: null, allow: props.allow })).not.toBeNull();
});

it('refuses before any fetch, answers a redirect unfollowed, and logs the host only', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const fetchMock = vi.fn(async (request: Request) =>
    new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } }));
  const refused = await entry(fetchMock).fetch(new Request('https://files.example.com/secret/path?token=abc'));
  expect(refused.status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
  const redirected = await entry(fetchMock).fetch(new Request('https://models.example.com/v1/x?token=abc'));
  expect(redirected.status).toBe(302); // handed back, so the app's next call is judged as a new one
  expect(fetchMock.mock.calls[0]![0].redirect).toBe('manual');
  const lines = log.mock.calls.map(([line]) => String(line));
  expect(lines.map((l) => JSON.parse(l))).toMatchObject([
    { event: 'region_egress', app: 'todo', tenant: 'team-a', host: 'files.example.com', verdict: 'refused' },
    { host: 'models.example.com', verdict: 'redirect', status: 302 },
  ]);
  for (const l of lines) expect(l).not.toMatch(/token|secret|\/v1/);
  log.mockRestore();
});

it.each([[''], [' '], ['models.example.com,'], ['models.example.com,,x.example.com'], ['*.example.com'], ['https://models.example.com'],
  ['models.example.com:443'], ['models.example.com/path'], ['127.0.0.1'], ['[::1]'], ['localhost'], [undefined]])(
  'a region list that is empty or has one unreadable entry closes everything: %j',
  (value) => {
    expect(egressAllowOf(value)).toEqual([]);
  },
);

it('a readable region list is kept whole, folded to lower case', () => {
  expect(egressAllowOf(' Models.Example.com , api.eu.example.org ')).toEqual(['models.example.com', 'api.eu.example.org']);
});

it('an app is handed the egress only behind the switch, carrying its own declared hosts', async () => {
  const placement = { team: 'demo', release: 'r1', deploymentRef: 'serving' };
  const run = async (extra: Record<string, unknown>) => {
    const load = vi.fn((_id: string, _code: () => Promise<WorkerLoaderWorkerCode>) => ({ getDurableObjectClass: () => ({}) }));
    const stub = vi.fn((options: unknown) => ({ stub: options }));
    const env = {
      ROUTES: { get: () => placement }, LOADER: { get: load }, RELEASES: { get: () => 'code' }, ...extra,
    } as never;
    const supervisor = new AppSupervisor({ facets: { get: (_n: string, start: () => void) => (start(), { fetch: () => new Response('ok') }), abort() {} }, exports: { RegionEgress: stub } } as never, env);
    const request = new Request('https://region.example.com/', {
      headers: { 'x-substrat-placement': JSON.stringify({ ...placement, app: 'todo', tenant: 't', scope: 's', hosts: ['models.example.com'] }) },
    });
    await (await supervisor.fetch(request)).text();
    return { code: await load.mock.calls[0]![1](), stub };
  };
  const off = await run({});
  expect(off.code.globalOutbound).toBeNull();
  expect(off.stub).not.toHaveBeenCalled();
  // The switch without the app's own network service starts no egress, and says so once; never the default network.
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  // The cluster's own addresses are part of the region's config: without them the egress stays closed too.
  const noList = await run({ REGION_EGRESS: 'on', EGRESS_NET: {}, REGION_EGRESS_HOSTS: 'models.example.com' });
  expect(noList.code.globalOutbound).toBeNull();
  const unbound = await run({ REGION_EGRESS: 'on', REGION_EGRESS_HOSTS: 'models.example.com' });
  expect(unbound.code.globalOutbound).toBeNull();
  expect(unbound.stub).not.toHaveBeenCalled();
  expect(log.mock.calls.map(([l]) => JSON.parse(String(l)).reason)).toEqual(['REGION_CLUSTER_ADDRESSES is missing, malformed or shorter than REGION_NODE_COUNT', 'EGRESS_NET is not bound']);
  log.mockRestore();
  const on = await run({ REGION_EGRESS: 'on', EGRESS_NET: {}, REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes', REGION_EGRESS_HOSTS: 'models.example.com' });
  expect(on.stub).toHaveBeenCalledWith({ props: { app: 'todo', tenant: 't', hosts: ['models.example.com'], allow: ['models.example.com'] } });
  expect(on.code.globalOutbound).toBeTruthy();
  expect(on.code.env).not.toHaveProperty('REGION_EGRESS_HOSTS');
});

it('a binding that does not refuse loopback keeps the egress closed, and says so', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const seen: string[] = [];
  const open = { fetch: async (r: Request | string) => (seen.push(String(r)), new Response('x')) } as never;
  const response = await new RegionEgress({ props } as never, { EGRESS_NET: open, REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' }).fetch(new Request('https://models.example.com/'));
  expect(response.status).toBe(503);
  expect(seen).not.toContain('https://models.example.com/'); // only probes went out, never the app's call
  expect(log.mock.calls.map(([l]) => JSON.parse(String(l)).event)).toContain('region_egress_unavailable');
  log.mockRestore();
});

it('counts loopback entries as nodes only when a local proof says so', () => {
  expect(clusterAddressesOf('127.0.0.1,::1', '2')).toBeNull();
  expect(clusterAddressesOf('127.0.0.1,::1', '2', true)).toEqual(['127.0.0.1', '[::1]']);
  expect(clusterAddressesOf('127.0.0.1', '2', true)).toBeNull();
});

it('names a public address the way the egress does', () => {
  expect(['8.8.8.8', '203.0.113.7', '1.1.1.1', '172.32.0.1', '2001:4860::1', '2606:4700::1'].map(isPublicAddress)).toEqual(Array(6).fill(true));
  expect(['10.1.1.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '198.18.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '64:ff9b::1', '2001:db8::1', '2001::1', '2002:808:808::1', '3fff::1'].map(isPublicAddress)).toEqual(Array(20).fill(false));
});

it.each([
  [undefined, '1', null], ['', '1', null], ['none', '1', null], // there is no "none": a region always lists its nodes
  ['203.0.113.7', '1', ['203.0.113.7']], [' 2001:4860::5 ,198.51.100.1', '2', ['[2001:4860::5]', '198.51.100.1']],
  ['203.0.113.7', undefined, null], ['203.0.113.7', '0', null], ['203.0.113.7', '1.5', null], ['203.0.113.7', 'two', null],
  ['203.0.113.7', '2', null], ['203.0.113.7,203.0.113.7', '2', null], // fewer entries than nodes, or the same one twice
  // Two nodes' private and public addresses are four entries; only the public ones count: 2 of 4 given is refused.
  ['10.0.0.1,10.0.0.2,203.0.113.7,203.0.113.8', '2', ['10.0.0.1', '10.0.0.2', '203.0.113.7', '203.0.113.8']],
  ['10.0.0.1,10.0.0.2,203.0.113.7', '2', null], ['10.0.0.1,10.0.0.2', '2', null], ['10.0.0.1,172.16.0.1,192.168.0.1,100.64.0.1', '2', null],
  ['127.0.0.1,::1', '2', null], ['fe80::1,fd00::1', '2', null], ['203.0.113.7,2001:4860::5', '2', ['203.0.113.7', '[2001:4860::5]']], ['203.0.113.7,2001:db8::5', '2', null],
  ['999.1.1.1', '1', null], ['a.example.com', '1', null], ['10.0.0.1,', '1', null],
])(
  'the cluster address list %j for %j nodes reads as %j (missing, malformed or short closes the egress)',
  (value, nodes, expected) => {
    expect(clusterAddressesOf(value, nodes)).toEqual(expected);
  },
);

it('sends the call with the URL\'s Host, never the app\'s, and passes a streamed answer through', async () => {
  const seen: Request[] = [];
  const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('one ')); c.enqueue(new TextEncoder().encode('two')); c.close(); } });
  const response = await entry(async (r) => (seen.push(r), new Response(body, { status: 200 }))).fetch(
    new Request('https://models.example.com/v1', { headers: { host: 'other.example.org', 'x-keep': 'yes' } }),
  );
  expect(await response.text()).toBe('one two');
  expect(seen[0]!.headers.get('host')).toBeNull();
  expect(seen[0]!.headers.get('x-keep')).toBe('yes');
});

it('refuses a WebSocket in the region\'s own words, before any connection', async () => {
  const fetchMock = vi.fn();
  const response = await entry(fetchMock).fetch(new Request('https://models.example.com/socket', { headers: { upgrade: 'websocket' } }));
  expect(response.status).toBe(403);
  expect(await response.text()).toContain('a WebSocket does not leave this region');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('a probe that times out closes the egress for a pause and is asked again; a definite answer is kept for good', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const refuse = () => Promise.reject(new Error('Connection to the host is not allowed'));
  let slow = true;
  let asked = 0;
  const net = { fetch: () => { asked++; return slow ? Promise.reject(timeout) : refuse(); } } as unknown as Fetcher;
  let clock = 0;
  const ask = () => bindingRefusesRanges(net, ['203.0.113.5'], 5000, () => clock);
  expect(await ask()).toBe(false);
  const first = asked;
  slow = false;
  clock = 4999;
  expect(await ask()).toBe(false); // still closed, and not asked again inside the pause
  expect(asked).toBe(first);
  clock = 5000;
  expect(await ask()).toBe(true); // asked again, every address refused
  const kept = asked;
  clock = 10_000_000;
  expect(await ask()).toBe(true);
  expect(asked).toBe(kept); // a definite answer is never asked again
  // An address reached (a connect that is not a refusal) is definite too: closed, kept.
  const open = { fetch: () => Promise.reject(new Error('connect failed')) } as unknown as Fetcher;
  expect(await bindingRefusesRanges(open, ['203.0.113.5'], 0)).toBe(false);
});
