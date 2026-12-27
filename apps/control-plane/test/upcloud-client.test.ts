import { describe, expect, it } from 'vitest';
import { diskName, NODE_FIREWALL, nodeFirewall, plan, provisionForm } from '../src/region-provision/plan.js';
import { guardedProvider, RUN_LABEL, type ProviderClient } from '../src/region-provision/provider.js';
import { advance, startRun, stopRun, undo, type RunDeps, type RunRecord } from '../src/region-provision/run.js';
import { DEPLOY_PUBLIC_KEY, FakeVault, NODE_START_DONE } from './region-provision-fake.js';
import { bucketPolicy, centsToUnits, reachOfPolicy, cidrRange, policyName, upcloudClient } from '../src/region-provision/upcloud.js';
import { providerClientContractSuite, type ClientUnderTest, type ProviderDouble } from './provider-client-contract.js';
import { TEMPLATE_UUID, UpcloudWire } from './upcloud-wire.js';

const TEMPLATE = 'Ubuntu Server 24.04 LTS (Noble Numbat)';
const CIDR = '172.16.0.0/22'; // the documentation's own example range

function make(wire: UpcloudWire, token: string, log: string[], withId = true): ProviderClient {
  const tokenId = wire.tokens.get(token)?.id ?? wire.issue(token);
  return upcloudClient({
    token, ...(withId ? { tokenId } : {}), fetch: wire.fetch, templateTitle: TEMPLATE, privateCidr: CIDR,
    log: (line) => log.push(line), stopPollMs: 1, sleep: async () => undefined,
  });
}

/** The double: the wire is the provider; the client is made as the provisioning would make it, with the token's id unless the provider can only let it expire. */
function upcloudDouble(): ProviderDouble & ClientUnderTest {
  const wire = new UpcloudWire();
  const log: string[] = [];
  return {
    paging: 'offsets',
    zone: 'zone-1',
    serverPlan: '2xCPU-4GB',
    client(token) {
      const withId = make(wire, token, log);
      const withoutId = make(wire, token, log, false);
      return { ...withId, revokeToken: () => (wire.revokeAnswer === 'expires' ? withoutId : withId).revokeToken() };
    },
    fault: (operation, fault) => wire.fault(operation, fault),
    pageSize: (size) => void (wire.pageCap = size),
    expire: (token) => void (wire.tokens.get(token)!.expired = true),
    revokeAnswers: (answer) => void (wire.revokeAnswer = answer),
    held(kind, name) {
      if (kind === 'server') return wire.servers.filter((s) => s.hostname === name).length;
      if (kind === 'disk') return wire.disks.filter((d) => d.title === name).length;
      if (kind === 'network') return wire.networks.filter((n) => n.name === name).length;
      if (kind === 'storage') return wire.services.filter((s) => s.name === name).length;
      if (kind === 'bucket') return wire.services.flatMap((s) => s.buckets).filter((b) => b.name === name && !b.deleted).length;
      if (kind === 'user') return wire.services.flatMap((s) => s.users).filter((u) => u.username === name).length;
      return 0;
    },
    putObjects: (bucket, count) => {
      for (const b of wire.services.flatMap((s) => s.buckets).filter((x) => x.name === bucket && !x.deleted)) b.objects = count === 'unknown' ? -1 : count;
    },
    bucketListing: (bucket, state) => {
      for (const b of wire.services.flatMap((s) => s.buckets).filter((x) => x.name === bucket && !x.deleted)) {
        b.listed = state.objects === true;
        b.uploads = state.uploads === true;
        b.versioning = state.versioning === 'enabled' ? 'Enabled' : state.versioning === 'suspended' ? 'Suspended' : undefined;
      }
    },
    reach: (user) => wire.reach(user),
    userDataOf: (name) => wire.servers.filter((s) => s.hostname === name && s.userData !== undefined).map((s) => s.userData!),
    expectedPrices: () => ({
      currency: 'EUR', taxIncluded: false, hoursPerMonth: 720,
      items: { 'server:2xCPU-4GB': { per: 'hour', amount: '0.044642' }, ipv4: { per: 'hour', amount: '0.00336' }, 'disk-gb': { per: 'hour', amount: '0.00028' } },
    }),
    logged: () => log,
    echoToken: () => wire.echoToken,
    // Scripted pages served as UpCloud serves a server list: by offset, each item a labelled server.
    async list(pages) {
      const token = 'paging-token-3e9a7c1f55';
      const run = 'run-paging';
      const chain: (typeof pages)[string][] = [];
      const seen = new Set<string>();
      for (let mark: string | undefined = ''; mark !== undefined && !seen.has(mark) && pages[mark] !== undefined; ) {
        seen.add(mark);
        const page: (typeof pages)[string] = pages[mark]!;
        chain.push(page);
        mark = page === 'fails' ? undefined : page.next;
      }
      const fetch: Parameters<typeof upcloudClient>[0]['fetch'] = async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset') ?? 0);
        let at = 0;
        for (const page of chain) {
          if (page === 'fails') return { status: 500, text: async () => '' };
          if (at === offset && page.items.length > 0) {
            const server = page.items.map((r) => ({ uuid: r.id, hostname: r.name, plan: '2xCPU-4GB', labels: { label: [{ key: RUN_LABEL, value: run }] } }));
            return { status: 200, text: async () => JSON.stringify({ servers: { server } }) };
          }
          at += page.items.length;
        }
        return { status: 200, text: async () => JSON.stringify({ servers: { server: [] } }) };
      };
      const listed = await upcloudClient({ token, fetch, templateTitle: TEMPLATE, privateCidr: CIDR }).labelled('server', run);
      return { items: listed.items.map((r) => ({ kind: 'server' as const, id: r.id, name: r.name, labels: {} })), complete: listed.complete };
    },
  };
}

providerClientContractSuite('the UpCloud client over its hand-written wire', upcloudDouble);

describe('the UpCloud client, as the documentation describes the API', () => {
  const world = () => {
    const wire = new UpcloudWire();
    const log: string[] = [];
    return { wire, log, client: make(wire, 'token-a8c3f0e17b2d', log) };
  };

  it('asks a GET again on 429 or 503, at most three times with doubling waits, and never sends a create twice', async () => {
    const wire = new UpcloudWire();
    let busy: { status: number; left: number } | undefined;
    const sent: string[] = [];
    const waits: number[] = [];
    const client = upcloudClient({
      token: 'token-5d0b7e21c4a9', tokenId: wire.issue('token-5d0b7e21c4a9'), templateTitle: TEMPLATE, privateCidr: CIDR,
      sleep: async (ms) => void waits.push(ms),
      fetch: async (url, init) => {
        sent.push(`${init?.method} ${new URL(url).pathname.replace(/^\/1\.3/, '')}`);
        if (busy && busy.left > 0) {
          busy.left--;
          return { status: busy.status, text: async () => '' };
        }
        return wire.fetch(url, init);
      },
    });
    // Twice too many requests, then the answer: read, after 500 and 1000 ms.
    busy = { status: 429, left: 2 };
    expect(await client.labelled('network', 'run')).toEqual({ items: [], complete: true });
    expect(waits.slice(0, 2)).toEqual([500, 1000]);
    expect(sent.slice(0, 3)).toEqual(['GET /network', 'GET /network', 'GET /network']);
    // Unavailable four times: three more tries, then the 503 is the answer.
    sent.length = 0; waits.length = 0;
    busy = { status: 503, left: 4 };
    await expect(client.labelled('network', 'run')).rejects.toMatchObject({ code: 'http-503' });
    expect(sent).toEqual(['GET /network', 'GET /network', 'GET /network', 'GET /network']);
    expect(waits).toEqual([500, 1000, 2000]);
    // A create is sent once, whatever it is answered.
    for (const status of [429, 503]) {
      sent.length = 0;
      busy = { status, left: 1 };
      await expect(client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } })).rejects.toMatchObject({ code: status === 429 ? 'rate-limited' : 'http-503' });
      expect(sent).toEqual(['POST /network']);
    }
  });

  it('creates a server as documented: a clone of the named template carrying the run\'s labels and a disk name from the server\'s, a public and a private interface, no password, user_data with the metadata service', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 }, userData: '#cloud-config\n' });
    const posted = wire.requests.find((r) => r.method === 'POST' && r.path === '/server')!.body as { server: Record<string, unknown> };
    expect(posted.server).toMatchObject({
      zone: 'zone-1', hostname: 'sr-run-server-1', title: 'sr-run-server-1', plan: '2xCPU-4GB', firewall: 'on', metadata: 'yes', user_data: '#cloud-config\n',
      labels: { label: [{ key: RUN_LABEL, value: 'run' }] },
      login_user: { create_password: 'no' },
      storage_devices: { storage_device: [{ action: 'clone', storage: '01000000-0000-4000-8000-000030240200', title: 'sr-run-server-1-disk', size: 50, tier: 'maxiops', labels: [{ key: RUN_LABEL, value: 'run' }] }] },
      networking: { interfaces: { interface: [{ type: 'public' }, { type: 'private', network: net.id }] } },
    });
  });

  it('sends a server\'s boot data byte for byte as user_data, with the metadata service on', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    // Any boot data: the client hands it on as it is, whatever it holds.
    const userData = Array.from({ length: 64 }, (_, n) => `boot data line ${n}: public values only`).join('\n');
    await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 }, userData });
    const posted = wire.requests.find((r) => r.method === 'POST' && r.path === '/server')!.body as { server: Record<string, unknown> };
    expect(posted.server.metadata).toBe('yes');
    expect(posted.server.user_data).toBe(userData);
    expect(new TextEncoder().encode(userData).length).toBeLessThanOrEqual(client.userDataMaxBytes);
  });

  it('asks for the run\'s label on every labelled list, pages by limit and offset to an empty page, and goes on past a page shorter than asked', async () => {
    const { wire, client } = world();
    for (const n of [1, 2, 3]) await client.create({ kind: 'network', name: `sr-run-net-${n}`, labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    wire.pageCap = 2; // the API answering fewer than the 100 asked
    wire.requests.length = 0;
    expect((await client.labelled('network', 'run')).items).toHaveLength(3);
    const onePass = [0, 2, 3].map((offset) => `/network?label=${encodeURIComponent(`${RUN_LABEL}=run`)}&limit=100&offset=${offset}`);
    // Walked twice: a list is read whole only when two passes in a row agree.
    expect(wire.requests.map((r) => r.path)).toEqual([...onePass, ...onePass]);
  });

  it('walks a list again when an item goes between two pages, so the item the shift skipped is still seen; passes that never agree answer not complete', async () => {
    const wire = new UpcloudWire();
    let between: (() => void) | undefined;
    const client = upcloudClient({
      token: 'token-91d0c3b7a2e5', tokenId: wire.issue('token-91d0c3b7a2e5'), templateTitle: TEMPLATE, privateCidr: CIDR, stopPollMs: 1, sleep: async () => undefined,
      fetch: async (url, init) => {
        const answer = await wire.fetch(url, init);
        if (new URL(url).searchParams.get('offset') === '0') between?.();
        return answer;
      },
    });
    for (const n of [1, 2, 3, 4]) await client.create({ kind: 'network', name: `sr-run-net-${n}`, labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    wire.pageCap = 2;
    // After the first page of the first pass, net-1 goes: offset 2 then starts at net-4, and net-3 is skipped.
    between = () => {
      between = undefined;
      wire.networks.splice(0, 1);
    };
    expect((await client.labelled('network', 'run')).items.map((n) => n.name)).toEqual(['sr-run-net-2', 'sr-run-net-3', 'sr-run-net-4']);
    // A list that changes under every pass is never answered complete.
    let n = 10;
    between = function again() {
      wire.networks.push({ ...wire.networks[0]!, uuid: `03${String(++n).padStart(6, '0')}-0000-4000-8000-000000000000`, name: `sr-run-net-${n}` });
      between = again;
    };
    expect(await client.labelled('network', 'run')).toMatchObject({ complete: false });
  });

  it('sets a firewall as UpCloud takes it: the private network as an address range, the last rule the default with a direction and an action only', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const server = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    await client.setFirewall(server.id, NODE_FIREWALL);
    expect(wire.servers[0]!.firewall).toEqual([
      { direction: 'in', action: 'accept', position: '1', family: 'IPv4', source_address_start: '172.16.0.0', source_address_end: '172.16.3.255' },
      { direction: 'out', action: 'accept', position: '2' },
      { direction: 'in', action: 'drop', position: '3' },
    ]);
  });

  it('reads prices in cents an hour into the account\'s currency per hour, takes only prices per one unit, and leaves a plan with them priced to the cent', async () => {
    const { client } = world();
    const prices = await client.prices('zone-1');
    expect(prices.items).not.toHaveProperty('server_memory');
    expect(plan({ regionId: 'eu-test', zone: 'zone-1', baseDomain: 'eu.example.test', nodes: 2, serverPlan: '2xCPU-4GB', diskGb: 50, ceilingMonthly: '200', deployPublicKey: 'A'.repeat(42) + 'E', nodeBundle: { version: '2026.12.27-1', sha256: 'a'.repeat(64) } }, prices)).toMatchObject({ ok: true, currency: 'EUR' });
    expect([centsToUnits('4.4642'), centsToUnits('0.028'), centsToUnits('100'), centsToUnits('0'), centsToUnits('1e-7')]).toEqual(['0.044642', '0.00028', '1', '0', undefined]);
    expect(cidrRange('10.1.2.3/24')).toEqual({ start: '10.1.2.0', end: '10.1.2.255' });
  });

  it('answers that a token it was given without its id can only expire, and asks the provider nothing', async () => {
    const wire = new UpcloudWire();
    const client = make(wire, 'token-b71e09c2d4f6', [], false);
    expect(await client.revokeToken()).toBe('expires');
    expect(wire.requests).toEqual([]);
  });

  it('removes a user\'s access keys before the user, since whether the user\'s removal takes them is not documented', async () => {
    const { wire, client } = world();
    const storage = await client.create({ kind: 'storage', name: 'sr-run-storage', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const user = await client.create({ kind: 'user', name: 'sr-run-user-nodes', parent: storage.id, config: { bucket: 'sr-run-bucket', prefix: 'fleet' } });
    await client.create({ kind: 'access-key', name: '', parent: user.id, config: {} });
    wire.requests.length = 0;
    await client.remove('user', user.id);
    expect(wire.requests.filter((r) => r.method === 'DELETE').map((r) => r.path.replace(/AKIA\d+/, 'KEY'))).toEqual([
      `/object-storage-2/${storage.id}/users/sr-run-user-nodes/access-keys/KEY`,
      `/object-storage-2/${storage.id}/users/sr-run-user-nodes/policies/sr-run-user-nodes-bucket`,
      `/object-storage-2/${storage.id}/users/sr-run-user-nodes`,
      `/object-storage-2/${storage.id}/policies/sr-run-user-nodes-bucket`,
    ]);
    expect(wire.services[0]!.policies).toEqual([]);
  });

  it('notes only the disk the clone made: a device that is the template, or has no title the run gave, is never noted', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    wire.answerAlso = [{ storage: TEMPLATE_UUID, storage_title: diskName('sr-run-server-1'), storage_size: 4, type: 'disk' }];
    const one = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    expect(one.disks).toEqual([wire.disks.find((d) => d.title === diskName('sr-run-server-1'))!.uuid]);
    wire.answerAlso = [];
    wire.answerWithoutTitles = true;
    const two = await client.create({ kind: 'server', name: 'sr-run-server-2', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    expect(two.disks).toEqual([]);
    // A read before a delete tells a template from a disk, and a disk gone from one still there.
    expect(await client.diskOf(TEMPLATE_UUID)).toMatchObject({ usage: 'other' });
    expect(await client.diskOf(one.disks![0]!)).toMatchObject({ usage: 'disk', name: diskName('sr-run-server-1'), parent: one.id });
    expect(await client.diskOf('01999999-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('clones from the public template, never a private one of the same title listed first, or from a configured id without a lookup', async () => {
    const { wire, client } = world();
    wire.templatesBefore = [{ uuid: '01000000-0000-4000-8000-0000aaaaaaaa', title: TEMPLATE, type: 'template', access: 'private' }];
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const spec = (name: string, parent: string) => ({ kind: 'server' as const, name, labels: { [RUN_LABEL]: 'run' }, parent, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    await client.create(spec('sr-run-server-1', net.id));
    const cloned = (i: number) => (wire.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/server'))[i]!.body as { server: { storage_devices: { storage_device: { storage: string }[] } } }).server.storage_devices.storage_device[0]!.storage;
    expect(cloned(0)).toBe(TEMPLATE_UUID);
    const configured = upcloudClient({
      token: 'token-4c8e1a7f3b20', tokenId: wire.issue('token-4c8e1a7f3b20'), templateTitle: 'not looked up', templateUuid: TEMPLATE_UUID,
      fetch: wire.fetch, privateCidr: CIDR, stopPollMs: 1, sleep: async () => undefined,
    });
    const lookups = wire.requests.filter((r) => r.path.endsWith('/storage/template')).length;
    await configured.create(spec('sr-run-server-2', net.id));
    expect(cloned(1)).toBe(TEMPLATE_UUID);
    expect(wire.requests.filter((r) => r.path.endsWith('/storage/template'))).toHaveLength(lookups);
  });

  it('asks for the clone encrypted and reads it back, reads the documented interfaces, and sends the UDP reply rules by address and port', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const spec = (name: string) => ({ kind: 'server' as const, name, labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const one = await client.create({ ...spec('sr-run-server-1'), config: { ...spec('sr-run-server-1').config, privateAddress: '172.16.0.11' } });
    const body = wire.requests.find((r) => r.method === 'POST' && r.path.endsWith('/server'))!.body as { server: { storage_devices: { storage_device: { encrypted?: string }[] }; networking: { interfaces: { interface: { type: string; ip_addresses: unknown }[] } } } };
    expect(body.server.storage_devices.storage_device[0]!.encrypted).toBe('yes');
    // The private interface is made at the address the run worked out, offered by DHCP.
    expect(body.server.networking.interfaces.interface.find((i) => i.type === 'private')!.ip_addresses).toEqual({ ip_address: [{ family: 'IPv4', address: '172.16.0.11', dhcp_provided: 'yes' }] });
    expect(await client.diskOf(one.disks![0]!)).toMatchObject({ encrypted: true });
    wire.ignoreEncrypted = true;
    const two = await client.create(spec('sr-run-server-2'));
    expect(await client.diskOf(two.disks![0]!)).toMatchObject({ encrypted: false });
    expect(await client.interfacesOf(one.id)).toEqual([
      { type: 'public', network: expect.any(String), families: ['IPv4'], addresses: ['198.51.100.10'] },
      { type: 'utility', network: expect.any(String), families: ['IPv4'], addresses: ['10.1.0.10'] },
      { type: 'private', network: net.id, families: ['IPv4'], addresses: ['172.16.0.11'] },
    ]);
    expect(client.firewallReplies).toBe('tcp-only');
    const rules = nodeFirewall({ firewallReplies: 'tcp-only', udpReplySources: { resolvers: ['192.0.2.53'], ntp: ['192.0.2.123'] } });
    await client.setFirewall(one.id, rules);
    expect(await client.firewallReads(one.id, rules)).toBe(true);
    expect(await client.firewallReads(one.id, NODE_FIREWALL)).toBe(false);
    wire.firewallReadDropsLast = true;
    expect(await client.firewallReads(one.id, rules)).toBe(false);
    expect(wire.servers.find((s) => s.uuid === one.id)!.firewall).toEqual([
      expect.objectContaining({ direction: 'in', action: 'accept', source_address_start: '172.16.0.0', source_address_end: '172.16.3.255' }),
      { direction: 'in', action: 'accept', position: '2', family: 'IPv4', protocol: 'udp', source_address_start: '192.0.2.53', source_address_end: '192.0.2.53', source_port_start: '53', source_port_end: '53', destination_port_start: '32768', destination_port_end: '60999' },
      { direction: 'in', action: 'accept', position: '3', family: 'IPv4', protocol: 'udp', source_address_start: '192.0.2.123', source_address_end: '192.0.2.123', source_port_start: '123', source_port_end: '123', destination_port_start: '32768', destination_port_end: '60999' },
      expect.objectContaining({ direction: 'out', action: 'accept' }),
      { direction: 'in', action: 'drop', position: '5' },
    ]);
  });

  it('reads a server, a network and an object storage by id whatever their labels, and a 404 as gone', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const srv = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const st = await client.create({ kind: 'storage', name: 'sr-run-storage', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    wire.servers[0]!.labels = [];
    expect(await client.readById('server', srv.id)).toMatchObject({ kind: 'server', id: srv.id, name: 'sr-run-server-1', labels: {} });
    expect(await client.readById('network', net.id)).toMatchObject({ kind: 'network', id: net.id, name: 'sr-run-network' });
    expect(await client.readById('storage', st.id)).toMatchObject({ kind: 'storage', id: st.id, name: 'sr-run-storage' });
    for (const kind of ['server', 'network', 'storage'] as const) expect(await client.readById(kind, '0a999999-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('refuses a by-id read answered for another id, and reads one user by its name under the storage\'s id, a missing one or a missing storage as gone', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const spec = (name: string) => ({ kind: 'server' as const, name, labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const [one, two] = [await client.create(spec('sr-run-server-1')), await client.create(spec('sr-run-server-2'))];
    const crossed = upcloudClient({
      token: 'token-a8c3f0e17b2d', fetch: (url, init) => wire.fetch(url.replace(`/server/${one.id}`, `/server/${two.id}`), init), templateTitle: TEMPLATE, privateCidr: CIDR, sleep: async () => undefined,
    });
    await expect(crossed.readById('server', one.id)).rejects.toMatchObject({ code: 'bad-answer' });
    const storage = await client.create({ kind: 'storage', name: 'sr-run-storage', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    await client.create({ kind: 'user', name: 'sr-run-user-nodes', parent: storage.id, config: { bucket: 'sr-run-bucket', prefix: 'fleet', access: 'nodes' } });
    expect(await client.userOf(storage.id, 'sr-run-user-nodes')).toEqual({ kind: 'user', id: `${storage.id}/sr-run-user-nodes`, name: 'sr-run-user-nodes', labels: {}, parent: storage.id });
    expect(await client.userOf(storage.id, 'sr-run-user-deploy')).toBeUndefined();
    expect(await client.userOf('0a999999-0000-4000-8000-000000000000', 'sr-run-user-nodes')).toBeUndefined();
    await client.create({ kind: 'user', name: 'sr-run-user-other', parent: storage.id, config: { bucket: 'sr-run-bucket', prefix: 'fleet', access: 'nodes' } });
    const crossedUser = upcloudClient({
      token: 'token-a8c3f0e17b2d', fetch: (url, init) => wire.fetch(url.replace('/users/sr-run-user-nodes', '/users/sr-run-user-other'), init), templateTitle: TEMPLATE, privateCidr: CIDR, sleep: async () => undefined,
    });
    await expect(crossedUser.userOf(storage.id, 'sr-run-user-nodes')).rejects.toMatchObject({ code: 'bad-answer' });
  });

  it('lists a disk with no type, so it is never lost from view, and its read says it is not a plain disk, so no undo deletes it', async () => {
    const { wire, client } = world();
    wire.disks.push({ uuid: '01000000-0000-4000-8000-0000eeeeeeee', title: diskName('sr-run-server-1'), size: 50, labels: [{ key: RUN_LABEL, value: 'run' }], untyped: true });
    expect((await client.labelled('disk', 'run')).items.map((d) => d.id)).toEqual(['01000000-0000-4000-8000-0000eeeeeeee']);
    expect(await client.diskOf('01000000-0000-4000-8000-0000eeeeeeee')).toMatchObject({ usage: 'other' });
  });

  it('reads a disk\'s backups and deletes the disk keeping them', async () => {
    const { wire, client } = world();
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const server = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const disk = wire.disks.find((d) => d.uuid === server.disks![0])!;
    disk.backups = ['01000000-0000-4000-8000-0000bbbbbbbb'];
    delete disk.server; // as once its server is gone
    expect(await client.diskOf(disk.uuid)).toMatchObject({ usage: 'disk', backups: ['01000000-0000-4000-8000-0000bbbbbbbb'] });
    await client.remove('disk', disk.uuid);
    expect(wire.requests.filter((r) => r.method === 'DELETE' && r.path.includes('/storage/')).map((r) => r.path)).toEqual([expect.stringMatching(/\/storage\/[^/?]+\?backups=keep$/)]);
    // A backup or a private template carrying the run's label and the disk's name is never listed as the run's disk.
    wire.disks.push({ ...disk, uuid: '01000000-0000-4000-8000-0000cccccccc', type: 'backup' }, { ...disk, uuid: '01000000-0000-4000-8000-0000dddddddd', type: 'template' });
    expect(await client.labelled('disk', 'run')).toEqual({ items: [], complete: true });
  });

  it('converges a user whose attach failed or whose attach answer was lost, and refuses a policy under its name that says another bucket', async () => {
    const wire = new UpcloudWire();
    let fail: ((path: string) => 'before' | 'after' | undefined) | undefined;
    const client = upcloudClient({
      token: 'token-2a7e5c9d01f4', tokenId: wire.issue('token-2a7e5c9d01f4'), templateTitle: TEMPLATE, privateCidr: CIDR, stopPollMs: 1, sleep: async () => undefined,
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        const when = init.method === 'POST' ? fail?.(path) : undefined;
        if (when === 'before') return { status: 503, text: async () => '' };
        const answer = await wire.fetch(url, init);
        return when === 'after' ? { status: 502, text: async () => '' } : answer;
      },
    });
    const storage = await client.create({ kind: 'storage', name: 'sr-run-storage', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const attach = (user: string) => (path: string) => (path.endsWith(`/users/${user}/policies`) ? 'once' : undefined);
    for (const [user, when] of [['sr-run-user-a', 'before'], ['sr-run-user-b', 'after']] as const) {
      let once = true;
      fail = (path) => (attach(user)(path) && once ? ((once = false), when) : undefined);
      await expect(client.create({ kind: 'user', name: user, parent: storage.id, config: { bucket: 'sr-run-bucket', prefix: 'fleet' } }), user).rejects.toMatchObject({ code: when === 'before' ? 'http-503' : 'http-502' });
      const id = `${storage.id}/${user}`;
      expect(await client.reachOf(id), user).toEqual(when === 'before' ? [] : ['sr-run-bucket/fleet:nodes']);
      await client.grantReach(id, { bucket: 'sr-run-bucket', prefix: 'fleet', access: 'nodes' });
      expect(await client.reachOf(id), user).toEqual(['sr-run-bucket/fleet:nodes']);
    }
    fail = undefined;
    // A policy someone made under the user's name, for another bucket: refused, left as it is, never attached.
    wire.services[0]!.policies.push({ name: policyName('sr-run-user-c'), document: encodeURIComponent(JSON.stringify(bucketPolicy({ bucket: 'someone-elses', prefix: 'fleet', access: 'nodes' }))) });
    await expect(client.create({ kind: 'user', name: 'sr-run-user-c', parent: storage.id, config: { bucket: 'sr-run-bucket', prefix: 'fleet' } })).rejects.toMatchObject({ code: 'policy-differs' });
    expect(await client.reachOf(`${storage.id}/sr-run-user-c`)).toEqual([]);
  });

  it('makes a user its own policy over one prefix of the bucket the run named, sent URL-encoded, and attaches it', async () => {
    const { wire, client } = world();
    const storage = await client.create({ kind: 'storage', name: 'sr-run-storage', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    await expect(client.create({ kind: 'user', name: 'sr-run-user-noprefix', parent: storage.id, config: { access: 'nodes', bucket: 'sr-run-bucket' } })).rejects.toMatchObject({ code: 'no-bucket' });
    wire.requests.length = 0;
    await client.create({ kind: 'user', name: 'sr-run-user-nodes', parent: storage.id, config: { access: 'nodes', bucket: 'sr-run-bucket', prefix: 'fleet' } });
    expect(wire.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /object-storage-2/${storage.id}/users`,
      `POST /object-storage-2/${storage.id}/policies`,
      `POST /object-storage-2/${storage.id}/users/sr-run-user-nodes/policies`,
    ]);
    const document = (wire.requests[1]!.body as { document: string }).document;
    const nodes = { bucket: 'sr-run-bucket', prefix: 'fleet', access: 'nodes' } as const;
    expect(JSON.parse(decodeURIComponent(document))).toEqual(bucketPolicy(nodes));
    // 214's documents, exactly: everything under <prefix>/v1/, listing only under it, the deploy versions
    // read-only to the nodes; the deploy user touches <prefix>/v1/deploy/ alone. The inspect user a removal makes
    // lists the bucket's key names, unfinished uploads and versioning state, and touches no object. No other action.
    expect(bucketPolicy(nodes)).toEqual({ Version: '2012-10-17', Statement: [
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::sr-run-bucket/fleet/v1/*'] },
      { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: ['arn:aws:s3:::sr-run-bucket'], Condition: { StringLike: { 's3:prefix': ['fleet/v1/*'] } } },
      { Effect: 'Deny', Action: ['s3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::sr-run-bucket/fleet/v1/deploy', 'arn:aws:s3:::sr-run-bucket/fleet/v1/deploy/*'] },
    ] });
    expect(bucketPolicy({ ...nodes, access: 'deploy' })).toEqual({ Version: '2012-10-17', Statement: [
      { Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], Resource: ['arn:aws:s3:::sr-run-bucket/fleet/v1/deploy/*'] },
      { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: ['arn:aws:s3:::sr-run-bucket'], Condition: { StringLike: { 's3:prefix': ['fleet/v1/deploy/*'] } } },
    ] });
    expect(bucketPolicy({ ...nodes, access: 'inspect' })).toEqual({ Version: '2012-10-17', Statement: [
      { Effect: 'Allow', Action: ['s3:ListBucket', 's3:ListBucketMultipartUploads', 's3:GetBucketVersioning'], Resource: ['arn:aws:s3:::sr-run-bucket'] },
    ] });
    expect(reachOfPolicy(bucketPolicy({ ...nodes, access: 'inspect' }))).toEqual({ bucket: 'sr-run-bucket', prefix: '', access: 'inspect' });
    for (const access of ['nodes', 'deploy'] as const) {
      expect(JSON.stringify(bucketPolicy({ ...nodes, access }))).not.toContain('"*"');
      expect(reachOfPolicy(bucketPolicy({ ...nodes, access }))).toEqual({ ...nodes, access });
    }
    // Anything but the exact document is not a reach the run gives: a widened prefix, a dropped Deny.
    const widened = bucketPolicy(nodes);
    expect(reachOfPolicy({ ...widened, Statement: widened.Statement.slice(0, 2) })).toBeUndefined();
    expect(reachOfPolicy({ ...widened, Statement: [...widened.Statement, { Effect: 'Allow', Action: ['s3:GetObject'], Resource: ['arn:aws:s3:::sr-run-bucket/*'] }] })).toBeUndefined();
  });

  it('reads an item listed without a labels field as carrying none in the look-alike walk only: a foreign one is passed over by name, one under the run\'s name is a look-alike, and the labelled list still throws', async () => {
    const wire = new UpcloudWire();
    let strip = false;
    const client = upcloudClient({
      token: 'token-9e1a4c7b2f05', tokenId: wire.issue('token-9e1a4c7b2f05'), templateTitle: TEMPLATE, privateCidr: CIDR, stopPollMs: 1, sleep: async () => undefined,
      fetch: async (url, init) => {
        const answer = await wire.fetch(url, init);
        const text = await answer.text();
        const path = new URL(url).pathname.replace(/^\/1\.3/, '');
        if (!strip || path !== '/server' || !text) return { status: answer.status, text: async () => text };
        const json = JSON.parse(text);
        return { status: answer.status, text: async () => JSON.stringify({ servers: { server: json.servers.server.map(({ labels: _l, ...x }: any) => x) } }) };
      },
    });
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const foreign = await client.create({ kind: 'server', name: 'someone-elses-db', labels: {}, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const alike = await client.create({ kind: 'server', name: 'sr-run-server-9', labels: {}, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const own = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    strip = true;
    // Judged by name alone: the run's own server, shown without labels, reads as one too (an undo keeps it by its recorded id).
    expect((await client.lookAlikes('server', 'run')).items.map((r) => r.id).sort()).toEqual([alike.id, own.id].sort());
    expect((await client.lookAlikes('server', 'run')).items.map((r) => r.id)).not.toContain(foreign.id);
    await expect(client.labelled('server', 'run')).rejects.toMatchObject({ code: 'bad-answer' });
  });

  it('throws on a listing it cannot read whole: an item without its id, name or labels, or a disk whose attachment is not stated', async () => {
    const wire = new UpcloudWire();
    let mangle: ((path: string, json: any) => any) | undefined;
    const client = upcloudClient({
      token: 'token-6c2f81a0e4d9', tokenId: wire.issue('token-6c2f81a0e4d9'), templateTitle: TEMPLATE, privateCidr: CIDR, stopPollMs: 1, sleep: async () => undefined,
      fetch: async (url, init) => {
        const answer = await wire.fetch(url, init);
        const text = await answer.text();
        const path = new URL(url).pathname.replace(/^\/1\.3/, '');
        return { status: answer.status, text: async () => (mangle && text ? JSON.stringify(mangle(path, JSON.parse(text))) : text) };
      },
    });
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 50 } });
    const cases: [string, Parameters<ProviderClient['labelled']>[0], (path: string, json: any) => any][] = [
      ['no labels', 'server', (path, json) => (path === '/server' ? { servers: { server: json.servers.server.map(({ labels: _l, ...x }: any) => x) } } : json)],
      ['no uuid', 'network', (path, json) => (path === '/network' ? { networks: { network: json.networks.network.map(({ uuid: _u, ...x }: any) => x) } } : json)],
      ['attachment not stated', 'disk', (path, json) => (path.startsWith('/storage/') ? { storage: { ...json.storage, servers: undefined } } : json)],
    ];
    for (const [why, kind, how] of cases) {
      mangle = how;
      await expect(client.labelled(kind, 'run'), why).rejects.toMatchObject({ code: 'bad-answer' });
    }
    mangle = undefined;
    expect((await client.labelled('disk', 'run')).items).toHaveLength(1);
  });

});

describe('the UpCloud client stopping a server', () => {
  it('asks a started server to stop once, and waits out a stop already under way without asking again: the provider refuses a stop of a server not started', async () => {
    const wire = new UpcloudWire();
    const client = make(wire, 'token-stop-aaaaaaaa', []);
    const net = await client.create({ kind: 'network', name: 'sr-run-network', labels: { [RUN_LABEL]: 'run' }, config: { zone: 'zone-1' } });
    const server = await client.create({ kind: 'server', name: 'sr-run-server-1', labels: { [RUN_LABEL]: 'run' }, parent: net.id, config: { zone: 'zone-1', plan: '2xCPU-4GB', diskGb: 25 } });
    const stops = () => wire.requests.filter((c) => c.method === 'POST' && c.path.endsWith('/stop')).length;
    wire.stopReads = 50; // a stop that outlasts one wait
    const slow = make(wire, 'token-stop-aaaaaaaa', []);
    await expect(upcloudClient({ token: 'token-stop-aaaaaaaa', tokenId: wire.tokens.get('token-stop-aaaaaaaa')!.id, fetch: wire.fetch, templateTitle: TEMPLATE, privateCidr: CIDR, stopPollMs: 1, stopWaitMs: 0, sleep: async () => undefined }).stopServer(server.id)).rejects.toThrow('stop-timeout');
    expect(stops()).toBe(1);
    wire.servers[0]!.stoppingReads = 2;
    await slow.stopServer(server.id); // still stopping: read until stopped, never asked again
    expect(stops()).toBe(1);
    await slow.remove('server', server.id);
    expect(wire.servers).toEqual([]);
  });
});

describe('the UpCloud client in an undo', () => {
  const RUN_ID = '01JZRUN000000000000000000A';
  const form = provisionForm.parse({ regionId: 'eu-test', zone: 'zone-1', baseDomain: 'eu-test.example.test', ceilingMonthly: '100', deployPublicKey: DEPLOY_PUBLIC_KEY, nodeBundle: { version: '1', sha256: 'a'.repeat(64) } });
  const settle = { ms: 60_000, lists: 3 };

  it('removes, on the second undo, a server the first one stopped but could not delete: the provider refuses the second stop, and the client reads the server stopped', async () => {
    const wire = new UpcloudWire();
    const client = (token: string) => guardedProvider(upcloudClient({
      token, tokenId: wire.issue(token), fetch: wire.fetch, templateTitle: TEMPLATE, udpReplySources: { resolvers: ['192.0.2.53'], ntp: ['192.0.2.123'] },
      stopPollMs: 1, stopWaitMs: 200, sleep: async () => undefined,
    }), token);
    const w = { t: Date.parse('2026-12-26T10:00:00Z'), stored: startRun(RUN_ID, form) as RunRecord };
    const deps: RunDeps = {
      provider: client('token-run-aaaaaaaa'), vault: new FakeVault(), persist: async (r) => void (w.stored = structuredClone(r)), otherLiveRuns: async () => [],
      register: async () => undefined, now: () => new Date(w.t), log: () => undefined, settle, nodeStart: NODE_START_DONE,
    };
    for (let i = 0; i < 60 && w.stored.steps.find((s) => s.key === 'server-2')!.status !== 'done'; i++) {
      await advance(w.stored, deps);
      w.t += 30_000;
    }
    expect(wire.servers).toHaveLength(2);
    w.stored = stopRun(w.stored, 'asked');
    wire.fault('remove', 'server-error'); // the first delete only
    const results = [];
    for (let n = 1; n <= 2; n++) {
      w.t += 600_000;
      const result = await undo(w.stored, { provider: client(`token-undo-${n}-bbbbbbb`), serves: async () => false, registered: async () => false, log: () => undefined, now: () => new Date(w.t), settle }, { tokenExpiresAt: new Date(w.t + 3600_000).toISOString(), deleteBucket: true });
      results.push(result);
      w.stored = result.record;
    }
    expect(results[0]!.failed).not.toEqual([]);
    expect(wire.servers).toEqual([]);
    expect(results[1]!.failed).toEqual([]);
    expect(results[1]!.token).toBe('revoked');
  });
});
