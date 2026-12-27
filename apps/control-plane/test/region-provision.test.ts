import { describe, expect, it } from 'vitest';
import {
  cidrBounds, BUILD_NEVER_LESS, privateAddressOf, diskName, doubtsInWords, ENCRYPTED_AT_REST, FIREWALL_UNKNOWN, FIREWALL_WINDOW, networkRefusals, interfacesInWords, leftInWords, NODE_FIREWALL, nodeFirewall, plan, UDP_REPLIES_DROPPED, PRICE_REFERENCE, PRICES_NOT_IN_THE_API, provisionForm, REGION_NODES_DEFAULT, REGION_SERVER_PLAN_DEFAULT, resourceName, stepsOf, stillCosting, type NodeStartKind, type PlannedStep,
} from '../src/region-provision/plan.js';
import { CREATE_TIMEOUT_MS, guardedProvider, ProviderError, RUN_LABEL, type CloudProvider, type ProviderClient, type Resource, type ResourceKind, type ResourceSpec } from '../src/region-provision/provider.js';
import {
  ACCOUNT_SEES_NONE, RUN_TOKEN_SEES_NONE, advance, attempt, NODES_NOT_BUILT, RecordChanged, removeKept, REVOKE_ATTEMPTS, runState, stepOpen, startRun, stopRun, undo, UndoRefused, UNCERTAIN_CAP, UNCERTAIN_SETTLE,
  type NodeStepAnswer, type RunDeps, type RunRecord, type StepRecord, type UndoDeps, type UndoOptions, type UndoOutcome,
} from '../src/region-provision/run.js';
import { NODE_BUNDLE_SHA256_WORDS, NODE_BUNDLE_VERSION_WORDS } from '../src/region-provision/node-bundle.js';
import { UPCLOUD_PRIVATE_CIDR_DEFAULT, UPCLOUD_UTILITY_RANGES } from '../src/region-provision/upcloud.js';
import { DEPLOY_PUBLIC_KEY, FakeCloud, FakeVault, NODE_START_DONE, PRICES } from './region-provision-fake.js';

const TOKEN = 'cloud-token-1d4b7f0e9a';
const NEW_TOKEN = 'cloud-token-5e8c2a71f0';
const RUN = '01JZRUN000000000000000000A';
const OTHER = '01JZRUN000000000000000000B';
const NEIGHBOUR = '01JZRUN000000000000000000AB'; // the same prefix: only the exact label may match
const form = provisionForm.parse({ regionId: 'eu-test', zone: 'zone-1', baseDomain: 'eu-test.example.test', ceilingMonthly: '60', deployPublicKey: DEPLOY_PUBLIC_KEY, nodeBundle: { version: '2026.12.27-1', sha256: 'a'.repeat(64) } });
const SETTLE = { ms: 60_000, lists: 3 };
const KINDS: ResourceKind[] = ['storage', 'bucket', 'user', 'access-key', 'network', 'server', 'disk'];
const EXPECTED = { storage: 1, bucket: 1, user: 2, 'access-key': 2, network: 1, server: 2, disk: 2 };

function world(options: { echoToken?: boolean } = {}) {
  const cloud = new FakeCloud({ prices: PRICES, ...(options.echoToken ? { echoToken: true } : {}) });
  const provider = guardedProvider(cloud.as(TOKEN), TOKEN);
  const vault = new FakeVault();
  const clock = { t: Date.parse('2026-12-26T10:00:00Z') };
  const logs: Record<string, unknown>[] = [];
  const registered: { regionId: string; runId: string }[] = [];
  /** The fleet registry as undo asks it: what register wrote, and whether it can be read at all. */
  const registry = { regions: new Set<string>(), down: false };
  /**
   * What the storer holds, per run, written as the storer's half of the contract says: only when the stored
   * record is the one before and not stopped, else `RecordChanged`.
   */
  const store = new Map<string, RunRecord>();
  const live: string[] = [];
  const deps: RunDeps = {
    provider,
    vault,
    persist: async (record) => {
      const stored = store.get(record.runId);
      if (!stored || stored.stopped || stored.rev !== record.rev - 1) throw new RecordChanged(`run ${record.runId} moved on`);
      store.set(record.runId, structuredClone(record));
    },
    otherLiveRuns: async () => live,
    now: () => new Date(clock.t),
    log: (line) => void logs.push(line),
    settle: SETTLE,
    register: async (input) => {
      registered.push(input);
      registry.regions.add(`${input.regionId}/${input.runId}`);
    },
    // The node-start steps are not built; the world stands them in as done, to reach the steps after them.
    nodeStart: NODE_START_DONE,
  };
  const undoDeps = (token = TOKEN, serves = false): UndoDeps => ({
    provider: guardedProvider(cloud.as(token), token), serves: async () => serves, log: (line) => void logs.push(line), now: deps.now, settle: SETTLE,
    registered: async (regionId, runId) => {
      if (registry.down) throw new Error('registry unreachable');
      return registry.regions.has(`${regionId}/${runId}`);
    },
  });
  /** The storer's own writes: a run is stored when started, and a stop is stored over whatever is there. */
  const begin = (runId = RUN): RunRecord => (store.set(runId, startRun(runId, form)), store.get(runId)!);
  const stop = (runId = RUN): RunRecord => (store.set(runId, stopRun(store.get(runId)!, 'a person asked')), store.get(runId)!);
  /** Undo as the storer runs it: a token that lives an hour, and the record it answers stored. */
  const undoing = async (deps: UndoDeps, options: Partial<UndoOptions> = {}) => {
    const out = await undo(store.get(RUN)!, deps, { tokenExpiresAt: new Date(clock.t + 3600_000).toISOString(), ...options });
    store.set(RUN, out.record);
    return out;
  };
  return { cloud, provider, vault, clock, logs, registered, registry, store, live, deps, undoDeps, begin, stop, undoing };
}
type World = ReturnType<typeof world>;

/** Advance the stored record until the run is no longer running, 30 s of clock per attempt. */
async function drive(w: World, until?: (r: RunRecord) => boolean, runId = RUN): Promise<RunRecord> {
  for (let i = 0; i < 300; i++) {
    const record = w.store.get(runId)!;
    if (runState(record) !== 'running' || until?.(record)) return record;
    await advance(record, w.deps);
    w.clock.t += 30_000;
  }
  throw new Error('the run did not finish');
}
/** The steps that create something at the provider; the others (check, firewall, bundle, secrets, ready, register, revoke) make nothing. */
const creating = stepsOf(form).filter((s) => ['storage', 'bucket', 'user', 'access-key', 'network', 'server'].includes(s.kind));
/** What the fake names a step's create by: its resource name, or `key@` and its user's name for an access key. */
const createTarget = (s: PlannedStep) => (s.kind === 'access-key' ? `key@${resourceName(RUN, s.parentKey!)}` : resourceName(RUN, s.key));
const stepDone = (key: string) => (r: RunRecord) => r.steps.find((s) => s.key === key)?.status === 'done';
const counts = (cloud: FakeCloud, runId = RUN) => Object.fromEntries(KINDS.map((k) => [k, cloud.count(k, runId)]));

describe('the plan', () => {
  it('gives no monthly sum or currency when a backup is kept beside a priced resource', () => {
    const said = leftInWords([
      { kind: 'disk', id: 'd-1', name: 'data', labels: {}, sizeGb: 100 },
      { kind: 'disk', id: 'b-1', name: 'b-1 of data', labels: {}, usage: 'backup' },
    ], PRICES, form);
    expect(said).toEqual({ words: expect.stringMatching(/^Left: disk data \(100 GB\), .* EUR a month excl\. tax until removed\. Kept backups, which may still cost money/) });
  });

  it('prices every server, disk, public address and the storage minimum, hourly and monthly, the two items the price API lacks from the dated table', () => {
    expect(PRICES.items['object-storage']).toBeUndefined();
    expect(PRICES_NOT_IN_THE_API).toMatchObject({ readOn: '2026-12-25', items: { 'object-storage': { amount: '5' }, 'private-network': { amount: '0' } } });
    const p = plan(form, PRICES);
    expect(p).toMatchObject({ ok: true, currency: 'EUR', taxIncluded: false, hourly: '0.08544', monthly: '57.416', totalMonthly: '57.416' });
    if (!('lines' in p)) throw new Error('unexpected refusal');
    expect(p.lines.map((l) => `${l.step} ${l.item}`)).toEqual([
      'storage object-storage', 'network private-network',
      'server-1 server:2xCPU-4GB', 'server-1 disk-gb', 'server-1 ipv4',
      'server-2 server:2xCPU-4GB', 'server-2 disk-gb', 'server-2 ipv4',
    ]);
  });

  it('refuses an item the price list does not price, rather than counting it free', () => {
    const { ipv4: _ipv4, ...items } = PRICES.items;
    expect(plan(form, { ...PRICES, items })).toEqual({ ok: false, refused: 'unpriced', items: ['ipv4'] });
  });

  it('judges the ceiling on the total including what an earlier stopped run still costs, priced from what the provider holds under its label', async () => {
    const w = world();
    w.cloud.plant({ kind: 'server', id: 'old-server', name: resourceName(OTHER, 'server-1'), labels: { [RUN_LABEL]: OTHER }, plan: '2xCPU-4GB' });
    w.cloud.plant({ kind: 'disk', id: 'old-disk', name: diskName(resourceName(OTHER, 'server-1')), labels: { [RUN_LABEL]: OTHER }, parent: 'old-server', sizeGb: 50 });
    w.cloud.plant({ kind: 'server', id: 'stranger', name: resourceName(OTHER, 'server-2'), labels: {} });
    w.cloud.plant({ kind: 'server', id: 'labelled', name: 'someone-elses-db', labels: { [RUN_LABEL]: OTHER }, plan: '2xCPU-4GB' });
    const earlier = await stillCosting(w.provider, PRICES, [{ runId: OTHER, form }]);
    expect(earlier).toEqual({ monthly: '26.208' });
    expect(plan(form, PRICES, '26.208')).toMatchObject({ ok: false, refused: 'over-ceiling', totalMonthly: '83.624', ceilingMonthly: '60' });
  });

  it('leaves the firewall unknown only for a provider that says nothing of it, refuses a stateless one with no UDP source, and says what encryption costs', () => {
    const sources = { resolvers: ['192.0.2.53'], ntp: ['192.0.2.123'] };
    expect(plan(form, PRICES)).toMatchObject({ ok: true, unknown: [FIREWALL_UNKNOWN], notes: [ENCRYPTED_AT_REST, FIREWALL_WINDOW, BUILD_NEVER_LESS] });
    expect(ENCRYPTED_AT_REST).toEqual(expect.stringMatching(/10-20% slower.*cannot be turned on later/));
    for (const udpReplySources of [undefined, { ...sources, ntp: [] }, { ...sources, resolvers: [] }]) {
      expect(plan(form, PRICES, '0', [], { firewallReplies: 'tcp-only', ...(udpReplySources ? { udpReplySources } : {}) })).toEqual({ ok: false, refused: 'network', reasons: [UDP_REPLIES_DROPPED] });
    }
    expect(UDP_REPLIES_DROPPED).toContain('30 s');
    expect(plan(form, PRICES, '0', [], { firewallReplies: 'tcp-only', udpReplySources: sources })).not.toHaveProperty('unknown');
    expect(plan(form, PRICES, '0', [], { firewallReplies: 'all' })).not.toHaveProperty('unknown');
  });

  it('refuses a form naming no node bundle, or one whose sha256 or version is malformed', () => {
    const { nodeBundle: _, ...bare } = form;
    expect(plan(bare, PRICES)).toEqual({ ok: false, refused: 'node-bundle', reasons: [expect.stringContaining('names no node bundle')] });
    expect(plan({ ...form, nodeBundle: { version: '', sha256: 'A'.repeat(64) } }, PRICES)).toEqual({
      ok: false, refused: 'node-bundle', reasons: [NODE_BUNDLE_SHA256_WORDS, NODE_BUNDLE_VERSION_WORDS],
    });
    // A run stored before the field existed still reads.
    expect(provisionForm.parse(bare)).toEqual(bare);
  });

  it('refuses a private network range outside the private ranges, not one CIDR, or over the provider\'s own network', () => {
    const facts = (privateCidr: string) => ({ firewallReplies: 'all' as const, privateCidr, reservedRanges: UPCLOUD_UTILITY_RANGES });
    for (const ok of [UPCLOUD_PRIVATE_CIDR_DEFAULT, '192.168.10.0/24', '172.31.255.0/24']) expect(plan(form, PRICES, '0', [], facts(ok)), ok).toMatchObject({ ok: true });
    const cases: [string, string][] = [
      ['192.0.2.0/24', 'does not lie inside 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16'],
      ['172.15.254.0/23', 'does not lie inside'],
      ['172.0.0.0/11', 'does not lie inside'],
      ['172.16.0.1/22', 'is not one IPv4 range in CIDR form'],
      ['172.16.0.0', 'is not one IPv4 range in CIDR form'],
      ['10.20.0.0/16', 'overlaps 10.0.0.0/8'],
    ];
    for (const [cidr, words] of cases) expect(plan(form, PRICES, '0', [], facts(cidr)), cidr).toMatchObject({ ok: false, refused: 'network', reasons: [expect.stringContaining(words)] });
    expect(networkRefusals({ privateCidr: '192.168.0.0/16', reservedRanges: ['192.168.200.0/24'] })).toEqual([expect.stringContaining('overlaps 192.168.200.0/24')]);
    expect(cidrBounds('172.16.0.0/22')).toEqual({ first: 0xac100000, last: 0xac1003ff });
    // Each node at its own address, worked out from the range: from the 11th address on, never the last.
    expect([1, 2, 3].map((n) => privateAddressOf('172.16.0.0/22', n))).toEqual(['172.16.0.11', '172.16.0.12', '172.16.0.13']);
    expect(privateAddressOf('10.0.0.248/29', 1)).toBeUndefined();
    expect(privateAddressOf('192.168.1.0/28', 4)).toBe('192.168.1.14');
    expect(privateAddressOf('192.168.1.0/28', 5)).toBeUndefined();
    expect(plan({ ...form, nodes: 5 }, PRICES, '0', [], facts('192.168.1.0/28'))).toMatchObject({ ok: false, refused: 'network', reasons: [expect.stringContaining('holds too few addresses for 5 nodes')] });
  });

  it('a stateless firewall admits the UDP replies of the configured resolvers and NTP servers only, each from its own address and port to the node\'s ephemeral ports, before the drop', () => {
    expect(nodeFirewall({ firewallReplies: 'all', udpReplySources: { resolvers: ['192.0.2.53'], ntp: ['192.0.2.123'] } })).toBe(NODE_FIREWALL);
    expect(nodeFirewall({ firewallReplies: 'tcp-only' })).toBe(NODE_FIREWALL);
    expect(nodeFirewall({ firewallReplies: 'tcp-only', udpReplySources: { resolvers: ['192.0.2.53', '192.0.2.54'], ntp: ['192.0.2.123'] } })).toEqual([
      NODE_FIREWALL[0],
      { direction: 'in', action: 'accept', protocol: 'udp', from: { address: '192.0.2.53' }, sourcePort: 53, toPorts: { start: 32768, end: 60999 } },
      { direction: 'in', action: 'accept', protocol: 'udp', from: { address: '192.0.2.54' }, sourcePort: 53, toPorts: { start: 32768, end: 60999 } },
      { direction: 'in', action: 'accept', protocol: 'udp', from: { address: '192.0.2.123' }, sourcePort: 123, toPorts: { start: 32768, end: 60999 } },
      NODE_FIREWALL[1],
      NODE_FIREWALL[2],
    ]);
  });

  it('does not believe a price zero or more than three times from the one read by hand, nor a plan or currency it has none for: both figures in words, before anything is made', () => {
    const server = (amount: string) => ({ ...PRICES, items: { ...PRICES.items, 'server:2xCPU-4GB': { per: 'hour' as const, amount } } });
    // 0.03 an hour is 20.16 a month against 26: believed. The API's figure read as units, not cents, is a hundredth.
    expect(plan(form, PRICES)).toMatchObject({ ok: true });
    const cases: [string, ReturnType<typeof plan>, object][] = [
      ['units for cents', plan(form, server('0.0003')), { item: 'server:2xCPU-4GB', listed: '0.2016', reference: '26' }],
      ['three times above', plan(form, server('0.3')), { item: 'server:2xCPU-4GB', listed: '201.6', reference: '26' }],
      ['zero', plan(form, server('0')), { item: 'server:2xCPU-4GB', listed: '0', reference: '26' }],
      ['an IPv4 a hundredth', plan(form, { ...PRICES, items: { ...PRICES.items, ipv4: { per: 'hour', amount: '0.00004' } } }), { item: 'ipv4', listed: '0.02688', reference: '3.47' }],
      ['a plan not read', plan({ ...form, serverPlan: '4xCPU-8GB' }, { ...PRICES, items: { ...PRICES.items, 'server:4xCPU-8GB': { per: 'hour', amount: '0.06' } } }), { item: 'server:4xCPU-8GB', listed: '40.32' }],
      ['another currency', plan(form, { ...PRICES, currency: 'SEK' }), { item: 'server:2xCPU-4GB', listed: '20.16' }],
    ];
    for (const [why, refused, doubt] of cases) expect(refused, why).toMatchObject({ ok: false, refused: 'price-doubt', doubts: expect.arrayContaining([doubt]) });
    expect(doubtsInWords([{ item: 'server:2xCPU-4GB', listed: '0.2016', reference: '26' }], 'EUR')).toBe(
      `the price list is not believed: server:2xCPU-4GB reads 0.2016 EUR a month against 26 EUR read by hand on ${PRICE_REFERENCE.readOn} (more than 3 times apart, or zero, is not known); nothing was made`,
    );
  });

  it('refuses a rate finer than the money helpers keep, rather than rounding it down', () => {
    const items = { ...PRICES.items, 'disk-gb': { per: 'hour' as const, amount: '0.0001009' } };
    expect(plan(form, { ...PRICES, items })).toEqual({ ok: false, refused: 'unpriced', items: ['disk-gb'] });
  });

  it('reserves what an earlier run\'s open step may have made that no list shows yet, and never counts it twice once listed', async () => {
    const w = world();
    const earlier = [{ runId: OTHER, form, open: ['server-1'] }];
    expect(await stillCosting(w.provider, PRICES, earlier)).toEqual({ monthly: '26.208' });
    w.cloud.plant({ kind: 'server', id: 'old-server', name: resourceName(OTHER, 'server-1'), labels: { [RUN_LABEL]: OTHER }, plan: '2xCPU-4GB' });
    w.cloud.plant({ kind: 'disk', id: 'old-disk', name: diskName(resourceName(OTHER, 'server-1')), labels: { [RUN_LABEL]: OTHER }, parent: 'old-server', sizeGb: 50 });
    expect(await stillCosting(w.provider, PRICES, earlier)).toEqual({ monthly: '26.208' });
  });

  // A capped step is open and may have made up to UNCERTAIN_CAP copies under its name: each listed copy is
  // counted, and the plan when no list shows one yet, so the ceiling never reads lower than what may be running.
  it.each([
    { copies: 0, open: true, monthly: '26.208' }, { copies: 1, open: true, monthly: '26.208' },
    { copies: 2, open: true, monthly: '52.416' }, { copies: 3, open: true, monthly: '78.624' },
    { copies: 0, open: false, monthly: '0' }, { copies: 2, open: false, monthly: '52.416' }, { copies: 3, open: false, monthly: '78.624' },
  ])('counts $copies listed copies of a step (open: $open) as $monthly a month', async ({ copies, open, monthly }) => {
    const w = world();
    const name = resourceName(OTHER, 'server-1');
    for (let i = 0; i < copies; i++) {
      w.cloud.plant({ kind: 'server', id: `copy-${i}`, name, labels: { [RUN_LABEL]: OTHER }, plan: '2xCPU-4GB' });
      w.cloud.plant({ kind: 'disk', id: `copy-disk-${i}`, name: diskName(name), labels: { [RUN_LABEL]: OTHER }, parent: `copy-${i}`, sizeGb: 50 });
    }
    expect(await stillCosting(w.provider, PRICES, [{ runId: OTHER, form, ...(open ? { open: ['server-1'] } : {}) }])).toEqual({ monthly });
  });

  it('defaults to two nodes of the one named size', () => {
    expect(stepsOf(form).filter((s) => s.kind === 'server').map((s) => s.config.plan)).toEqual(Array(REGION_NODES_DEFAULT).fill(REGION_SERVER_PLAN_DEFAULT));
  });
});

describe('a run', () => {
  it('checks the network facts again at register: a range over the provider\'s own network registers nothing', async () => {
    const w = world();
    w.begin();
    const record = await drive(w, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
    expect(record.steps.find((s) => s.status !== 'done')?.key).toBe('register');
    w.cloud.privateCidr = '10.0.0.0/22';
    w.cloud.reservedRanges = UPCLOUD_UTILITY_RANGES;
    Object.assign(w.deps, { provider: guardedProvider(w.cloud.as(TOKEN), TOKEN) });
    const ended = await drive(w);
    expect(ended.steps.find((s) => s.key === 'register')).toMatchObject({ status: 'refused', error: expect.stringContaining('the private network range 10.0.0.0/22 overlaps 10.0.0.0/8') });
    expect(w.registered).toEqual([]);
  });

  it('finishes through a failure at every create, the price list and the revoke, with one of everything and both firewalls set', async () => {
    const w = world();
    for (const s of creating) w.cloud.failOnce.add(`create:${createTarget(s)}`);
    w.cloud.failOnce.add('prices');
    w.cloud.failOnce.add('revoke');
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    // Every failure staged fired, the access keys' included.
    expect([...w.cloud.failOnce]).toEqual([]);
    expect(counts(w.cloud)).toEqual(EXPECTED);
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.registered).toHaveLength(1);
    expect([...w.cloud.firewalls.values()]).toEqual([NODE_FIREWALL, NODE_FIREWALL]);
    expect(record.steps.at(-1)).toMatchObject({ key: 'revoke', status: 'done', outcome: 'revoked' });
  });

  it('never makes a second one when a create succeeds with its answer lost and lists show it late', async () => {
    const w = world();
    w.cloud.listLag = 2;
    for (const s of creating) w.cloud.loseAnswer.add(createTarget(s));
    w.begin();
    // Before the register step (whose key sweep would hide a stray key): each user holds exactly one key.
    await drive(w, stepDone('key-deploy'));
    for (const user of ['user-nodes', 'user-deploy']) {
      const id = w.cloud.resources.find((r) => r.kind === 'user' && r.name === resourceName(RUN, user))!.id;
      expect(w.cloud.resources.filter((r) => r.kind === 'access-key' && r.parent === id), user).toHaveLength(1);
    }
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    // Every lost answer staged was lost, the access keys' included.
    expect([...w.cloud.loseAnswer]).toEqual([]);
    expect(w.cloud.duplicates).toEqual([]);
    expect(counts(w.cloud)).toEqual(EXPECTED);
  });

  it('a lost answer and lists lagging past the settle time: a run server no step records gets the rules once a list shows it, and the run is refused, never done', async () => {
    const w = world();
    w.cloud.listLag = 4;
    w.cloud.loseAnswer.add(resourceName(RUN, 'server-1'));
    w.begin();
    const record = await drive(w);
    const servers = w.cloud.resources.filter((r) => r.kind === 'server');
    expect(servers).toHaveLength(3);
    for (const server of servers) expect(w.cloud.firewalls.get(server.id)).toEqual(NODE_FIREWALL);
    const recorded = record.steps.filter((s) => s.key.startsWith('server-')).map((s) => s.id);
    const orphan = servers.find((r) => !recorded.includes(r.id))!;
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'register')).toMatchObject({
      status: 'refused', error: expect.stringMatching(new RegExp(`no step records: Left: server ${orphan.name} \\(2xCPU-4GB\\), .* EUR a month excl\\. tax until removed\\. Undo the run`)),
    });
    expect(w.registered).toEqual([]);
  });

  it('a server carrying the run\'s label under a name the run did not give is left alone and named', async () => {
    const w = world();
    w.cloud.plant({ kind: 'server', id: 'someone-elses-db', name: 'someone-elses-db', labels: { [RUN_LABEL]: RUN }, plan: '2xCPU-4GB' });
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.firewalls.has('someone-elses-db')).toBe(false);
    expect(record.steps.find((s) => s.key === 'firewall-1')).toMatchObject({ status: 'done', outcome: expect.stringContaining('left alone: server someone-elses-db (someone-elses-db)') });
  });

  it('takes a create answered without an id as an answer not known: never done on it, found later by label and name, made once', async () => {
    const w = world();
    w.cloud.listLag = 2;
    for (const key of ['network', 'storage', 'server-1', 'bucket']) w.cloud.emptyAnswer.add(resourceName(RUN, key));
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.emptyAnswer.size).toBe(0);
    expect(w.cloud.duplicates).toEqual([]);
    expect(counts(w.cloud)).toEqual(EXPECTED);
    expect(record.steps.map((s) => s.id ?? 'none')).not.toContain('');
  });

  it('finishes a user whose policy call failed by converging it on the next attempt: the step is done on a read showing it reaches the run\'s bucket', async () => {
    const w = world();
    w.cloud.stage((op) => op === `policy:${resourceName(RUN, 'user-nodes')}`, 'http-503');
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.cloud.reach.get(resourceName(RUN, 'user-nodes'))).toEqual([`${resourceName(RUN, 'bucket')}/fleet:nodes`]);
    expect(w.cloud.reach.get(resourceName(RUN, 'user-deploy'))).toEqual([`${resourceName(RUN, 'bucket')}/fleet:deploy`]);
  });

  it('refuses, naming it, a user that already reaches another bucket: never accepted, never widened', async () => {
    const w = world();
    const user = resourceName(RUN, 'user-nodes');
    w.cloud.reach.set(user, ['someone-elses-bucket']);
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'user-nodes')).toMatchObject({ status: 'refused', error: expect.stringContaining('already reaches someone-elses-bucket') });
    expect(w.cloud.reach.get(user)).toEqual(['someone-elses-bucket']);
    expect(w.cloud.count('access-key', RUN)).toBe(0);
  });

  it('refuses a step whose name a look-alike without the run\'s label holds: never taken as the run\'s, never read as absent, nothing made beside it', async () => {
    const w = world();
    w.cloud.plant({ kind: 'network', id: 'look-alike', name: resourceName(RUN, 'network'), labels: {} });
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'network')).toMatchObject({ status: 'refused', error: expect.stringMatching(/^unlabelled: a network named .* \(look-alike\) exists without the run's label/) });
    expect(w.cloud.resources.filter((r) => r.kind === 'network').map((r) => r.id)).toEqual(['look-alike']);
  });

  it('refuses an object storage that answers an address without TLS, before any user or key is made', async () => {
    const w = world();
    w.cloud.endpointScheme = 'http';
    w.begin();
    const record = await drive(w);
    expect(record.steps.find((s) => s.key === 'storage')).toMatchObject({ status: 'refused', error: expect.stringContaining('no https address') });
    expect(w.cloud.count('user', RUN)).toBe(0);
  });

  it('gives each region its own bucket and users, each reaching only its own bucket, and a resumed run only its own', async () => {
    const other = '01JZRUN000000000000000000B';
    const w = world();
    w.cloud.revokeAnswer = 'expires'; // one test token for both runs: the first must not revoke it under the second
    w.begin();
    // The first region's run stops half-way and is resumed: it finds what it made and makes nothing twice.
    await drive(w, stepDone('user-deploy'));
    expect(runState(await drive(w))).toBe('done');
    w.begin(other);
    w.store.set(other, { ...w.store.get(other)!, form: { ...form, regionId: 'eu-second', baseDomain: 'eu-second.example.test' } });
    expect(runState(await drive(w, undefined, other))).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    const names = (run: string) => ['bucket', 'user-nodes', 'user-deploy'].map((k) => resourceName(run, k));
    expect(names(RUN).filter((n) => names(other).includes(n))).toEqual([]);
    for (const run of [RUN, other]) {
      expect(w.cloud.count('bucket', run)).toBe(1);
      for (const user of names(run).slice(1)) expect(w.cloud.reach.get(user)?.[0]).toMatch(new RegExp(`^${resourceName(run, 'bucket')}/fleet:(nodes|deploy)$`));
    }
  });

  it('never makes a second one when the process ends between a create and its record (finding 1): the stored step says creating', async () => {
    const w = world();
    w.begin();
    const record = await drive(w, stepDone('storage'));
    // A list that lags inside the settle window: before this fix the stored step said `waiting`, and the
    // next attempt created again at once. A lag beyond the window is what `UNCERTAIN_SETTLE` is sized against.
    w.cloud.listLag = SETTLE.lists - 1;
    await attempt(record, 'bucket', w.deps); // the bucket is made; its answer is never stored
    expect(w.store.get(RUN)!.steps.find((s) => s.key === 'bucket')).toMatchObject({ status: 'creating', failedCreates: 1 });
    expect(runState(await drive(w))).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.cloud.count('bucket', RUN)).toBe(1);
  });

  it('makes one server when two advances of the run overlap: the second write is refused before its create (A)', async () => {
    const w = world();
    w.begin();
    const record = await drive(w, stepDone('network'));
    const both = await Promise.allSettled([advance(record, w.deps), advance(record, w.deps)]);
    expect(both.map((b) => b.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(both.find((b) => b.status === 'rejected')).toMatchObject({ reason: expect.any(RecordChanged) });
    expect(runState(await drive(w))).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(counts(w.cloud)).toEqual(EXPECTED);
  });

  it('makes nothing after a stop stored while a create is in flight, registers nothing, and undo finds what that create made (A, B)', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('network'));
    const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
    await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
    const stored = w.store.get(RUN)!;
    expect(stored).toMatchObject({ stopped: 'a person asked', steps: expect.arrayContaining([expect.objectContaining({ key: 'server-1', status: 'creating' })]) });
    expect(await advance(stored, w.deps)).toBe(stored);
    expect(w.cloud.count('server', RUN)).toBe(1);
    expect(w.registered).toEqual([]);
    w.clock.t += SETTLE.ms;
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true, acceptUnaccounted: true });
    expect(out).toMatchObject({ accounted: ['server-1'], unaccounted: [], failed: [], remaining: [], token: 'revoked' });
    expect(out.tokenExpiresAt).toBeUndefined();
    expect(counts(w.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));
  });

  it('accounts a server gone on a direct read (404) after its delete, whatever a list says; the list that failed still keeps the token', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('network'));
    const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
    await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
    w.clock.t += SETTLE.ms;
    const deps = w.undoDeps(NEW_TOKEN);
    // The third server list is the one after the delete: the first finds the open steps, the second the servers to remove.
    let serverLists = 0;
    const second: typeof deps = { ...deps, provider: { ...deps.provider, labelled: async (kind, runId) => {
      if (kind === 'server' && ++serverLists === 3) throw new ProviderError('http-503');
      return deps.provider.labelled(kind, runId);
    } } };
    const out = await w.undoing(second, { deleteBucket: true, acceptUnaccounted: true });
    expect(w.cloud.count('server', RUN)).toBe(0);
    expect(out).toMatchObject({ accounted: ['server-1'], unaccounted: [], token: 'not-revoked', failed: [expect.objectContaining({ kind: 'server', id: '(list)' })] });
  });

  for (const [silentKinds, deleteBucket] of [[['user'], false], [['user', 'storage'], true]] as const) it(`never accounts a user as gone on a delete's answer (${silentKinds.join(' and ')} answered, nothing done): a direct read still showing it names it as remaining, and the token stays`, async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('bucket'));
    const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
    await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
    w.clock.t += SETTLE.ms;
    const deps = w.undoDeps(NEW_TOKEN);
    // The provider answers the delete and does nothing.
    const silent: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => ((silentKinds as readonly string[]).includes(kind) ? undefined : deps.provider.remove(kind, id)) } };
    const out = await w.undoing(silent, { acceptUnaccounted: true, deleteBucket });
    expect(w.cloud.count('user', RUN)).toBeGreaterThan(0);
    expect(out).toMatchObject({ unaccounted: expect.arrayContaining(['user-nodes']), token: 'not-revoked' });
    expect(out.left).toContainEqual(expect.objectContaining({ kind: 'user', name: resourceName(RUN, 'user-nodes'), reason: 'its delete answered, but a direct read of it still shows it' }));
    expect(out.remaining.map((r) => r.name)).toContain(resourceName(RUN, 'user-nodes'));
    expect(out.accounted).not.toContain('user-nodes');
  });

  it(`ends done with the token flagged NOT revoked when the revoke fails ${REVOKE_ATTEMPTS} times after the region is registered`, async () => {
    const w = world();
    w.begin();
    w.cloud.failAlways.add('revoke');
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    expect(record.steps.find((s) => s.key === 'revoke')).toMatchObject({
      status: 'done', attempts: REVOKE_ATTEMPTS, outcome: 'not-revoked', error: expect.stringMatching(/not revoked, so revoke it by hand at the provider/),
    });
    expect(w.cloud.revoked.size).toBe(0);
    expect(w.registered).toHaveLength(1);
  });

  it('treats a create that outlasts its timeout as one that may have happened; the timeout is below the settle time', async () => {
    expect(CREATE_TIMEOUT_MS).toBeLessThan(UNCERTAIN_SETTLE.ms);
    const hanging: ProviderClient = { ...world().cloud.as(TOKEN), create: () => new Promise(() => undefined) };
    await expect(guardedProvider(hanging, TOKEN, { createTimeoutMs: 5 }).create({ kind: 'network', name: 'n', labels: {}, config: {} }))
      .rejects.toMatchObject({ code: 'timeout' });
    // A client that throws before it returns a promise: refused at once, and its timer cleared (no late rejection).
    const throwing: ProviderClient = { ...world().cloud.as(TOKEN), create: () => { throw new Error('bad spec'); } };
    await expect(guardedProvider(throwing, TOKEN, { createTimeoutMs: 5 }).create({ kind: 'network', name: 'n', labels: {}, config: {} }))
      .rejects.toMatchObject({ code: 'failed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it('reads every page of a list, and meets a list not walked to the end as a failed one: never an absence (H)', async () => {
    const paged = world();
    paged.cloud.pageSize = 1;
    paged.begin();
    expect(runState(await drive(paged))).toBe('done');
    expect(counts(paged.cloud)).toEqual(EXPECTED);
    expect(paged.cloud.duplicates).toEqual([]);
    expect(paged.cloud.pagesRead).toBeGreaterThan(0);
    paged.stop();
    paged.registry.regions.clear();
    expect(await paged.undoing(paged.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(counts(paged.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));

    // The provider serves one page and stops: the name the step looks for may be on the next one.
    const w = world();
    w.cloud.pageSize = 1;
    for (const id of ['st-a', 'st-b']) w.cloud.plant({ kind: 'storage', id, name: `someone-elses-${id}`, labels: { [RUN_LABEL]: RUN } });
    w.begin();
    await drive(w, stepDone('check'));
    w.cloud.failOnce.add(`create:${resourceName(RUN, 'storage')}`);
    await drive(w, (r) => r.steps.find((s) => s.key === 'storage')?.status === 'uncertain');
    w.cloud.cutOff = true;
    await expect(w.provider.labelled('storage', RUN)).rejects.toMatchObject({ code: 'incomplete-list' });
    for (let i = 0; i < 2 * SETTLE.lists; i++) {
      await advance(w.store.get(RUN)!, w.deps);
      w.clock.t += SETTLE.ms;
    }
    expect(w.store.get(RUN)!.steps.find((s) => s.key === 'storage')).toMatchObject({ status: 'uncertain', absentLists: 0, failedCreates: 1, error: 'the provider answered incomplete-list' });
    expect(w.cloud.count('storage', RUN)).toBe(2);
    w.stop();
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).rejects.toThrow(/storage may have made something no list shows/);
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true, acceptUnaccounted: true });
    expect(out.failed.length).toBeGreaterThan(0);
    expect(out).toMatchObject({ unaccounted: ['storage'], token: 'not-revoked' });
  });

  it(`stops and asks a person after ${UNCERTAIN_CAP} creates of one step that were not seen to succeed`, async () => {
    const w = world();
    w.cloud.failAlways.add(`create:${resourceName(RUN, 'network')}`);
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'network')).toMatchObject({ status: 'refused', failedCreates: UNCERTAIN_CAP, error: expect.stringMatching(/a person looks/) });
    expect(w.cloud.count('network', RUN) + w.cloud.count('server', RUN)).toBe(0);
  });

  it('keeps the id of a storage it refused for its address, so an undo reads it by that id and names it when no list shows it', async () => {
    const w = world();
    w.cloud.endpointScheme = 'http';
    w.begin();
    const record = await drive(w);
    const storageStep = record.steps.find((s) => s.key === 'storage')!;
    expect(storageStep).toMatchObject({ status: 'refused', id: expect.any(String) });
    w.stop();
    w.clock.t += 600_000;
    w.cloud.resources.find((r) => r.kind === 'storage')!.visibleAfter = 1e9; // no list shows it
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.leftInWords).not.toBe('Nothing billed is left.');
    expect(out.leftInWords).toContain(resourceName(RUN, 'storage'));
    expect(out.token).toBe('not-revoked');
  });

  it('never says nothing billed is left while a create was sent and what it made is not known: it names what to look for, and gives no sum', async () => {
    const w = world();
    w.cloud.failAlways.add(`create:${resourceName(RUN, 'server-1')}`);
    w.begin();
    await drive(w);
    w.stop();
    w.clock.t += 600_000;
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true, acceptUnaccounted: true });
    expect(out.unaccounted).toEqual(['server-1']);
    expect(out.leftInWords).not.toContain('Nothing billed is left');
    expect(out.leftInWords).toContain(resourceName(RUN, 'server-1'));
    expect(out.leftMonthly).toBeUndefined();
  });

  it('a later pass over kept things still names a create whose result is not known', async () => {
    const w = world();
    w.cloud.failAlways.add(`create:${resourceName(RUN, 'server-1')}`);
    w.begin();
    await drive(w);
    w.stop();
    w.clock.t += 600_000;
    const first = await w.undoing(w.undoDeps(NEW_TOKEN), { acceptUnaccounted: true, revokeAnyway: true });
    expect(first.unaccounted).toEqual(['server-1']);
    const out = await removeKept(w.store.get(RUN)!, first.keptItems, w.undoDeps('cloud-token-third-5e2a'), { tokenExpiresAt: new Date(w.clock.t + 3600_000).toISOString() });
    expect(out.leftInWords).not.toBe('Nothing billed is left.');
    expect(out.leftInWords).toContain(resourceName(RUN, 'server-1'));
    expect(out.leftMonthly).toBeUndefined();
  });

  it('refuses while another run of the region is live, so two runs cannot each pass the ceiling (finding 5)', async () => {
    const w = world();
    await advance(w.begin(RUN), w.deps);
    w.live.push(RUN);
    w.begin(OTHER);
    const second = await drive(w, undefined, OTHER);
    expect(second.steps[0]).toMatchObject({ key: 'check', status: 'refused', error: expect.stringMatching(/live: one run at a time/) });
    w.live.length = 0;
    expect(runState(await drive(w))).toBe('done');
    expect(w.cloud.count('server', RUN) + w.cloud.count('server', OTHER)).toBe(2);
  });

  it('replaces a key whose secret the vault did not keep, and records our words, never the vault\'s', async () => {
    const w = world();
    w.vault.echoSecret = true;
    w.vault.failPut.add(resourceName(RUN, 'key-deploy'));
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.count('access-key', RUN)).toBe(2);
    const seen = JSON.stringify({ logs: w.logs, stored: w.store.get(RUN) });
    expect(seen).toContain('the vault did not keep the key secret');
    expect(seen).not.toMatch(/key-secret-|write refused/);
  });
});

describe('starting the nodes', () => {
  it('refuses at the check step while starting and confirming the nodes is not built: nothing is made, and the undo ends the run and revokes its token', async () => {
    const w = world();
    Object.assign(w.deps, { nodeStart: undefined });
    w.begin();
    const record = await drive(w);
    expect(record.steps[0]).toMatchObject({ key: 'check', status: 'refused', error: NODES_NOT_BUILT });
    expect(w.cloud.resources).toEqual([]);
    w.stop();
    expect(await w.undoing(w.undoDeps())).toMatchObject({ removed: [], failed: [], token: 'revoked' });
  });

  it('begins no create without the node-start steps, whatever step the record stands at: a record whose check is already done makes nothing', async () => {
    const w = world();
    const begun = w.begin();
    w.store.set(RUN, { ...begun, steps: begun.steps.map((s) => (s.key === 'check' ? { ...s, status: 'done' as const, attempts: 1 } : s)) });
    Object.assign(w.deps, { nodeStart: undefined });
    const record = await drive(w);
    expect(record.steps.find((s) => s.key === 'storage')).toEqual({ key: 'storage', status: 'refused', attempts: 1, error: NODES_NOT_BUILT });
    expect(w.cloud.resources).toEqual([]);
  });

  it('takes a node-start step as done only on the exact done it expects; any other answer refuses it, and nothing after it is made', async () => {
    const w = world();
    w.begin();
    const atBundle = await drive(w, stepDone('key-deploy'));
    const sha = form.nodeBundle!.sha256;
    const answers: unknown[] = [
      {}, null, 'done', { done: false, sha256: sha }, { outcome: 'x' }, { done: true }, { done: 'true', sha256: sha },
      { done: true, sha256: 'b'.repeat(64) }, { done: true, sha256: sha, extra: 1 }, { done: true, sha256: sha, outcome: 7 },
      { done: true, nodes: 2 }, { waiting: '' }, { refused: '' }, { waiting: 'x', done: true, sha256: sha },
    ];
    for (const answer of answers) {
      const step = await attempt(atBundle, 'bundle', { ...w.deps, nodeStart: { ...NODE_START_DONE, step: async () => answer as NodeStepAnswer } });
      expect(step, JSON.stringify(answer)).toMatchObject({ status: 'refused', error: expect.stringContaining(`did not answer done for sha256 ${sha}`) });
    }
    const atReady = await drive(w, stepDone('secrets'));
    const other = await attempt(atReady, 'ready-1', { ...w.deps, nodeStart: { ...NODE_START_DONE, step: async () => ({ done: true, node: resourceName(RUN, 'server-2') }) } });
    expect(other).toMatchObject({ status: 'refused', error: expect.stringContaining(`for node ${resourceName(RUN, 'server-1')}`) });
    expect(await attempt(atBundle, 'bundle', w.deps)).toMatchObject({ status: 'done' });
  });

  it('plans the bundle before every server, the secrets after every firewall, and each node ready before register', () => {
    const keys = stepsOf({ ...form, nodes: 3 }).map((s) => s.key);
    const at = (key: string) => keys.indexOf(key);
    for (const n of [1, 2, 3]) {
      expect(at('bundle')).toBeLessThan(at(`server-${n}`));
      expect(at(`firewall-${n}`)).toBeLessThan(at('secrets'));
      expect(at('secrets')).toBeLessThan(at(`ready-${n}`));
      expect(at(`ready-${n}`)).toBeLessThan(at('register'));
    }
  });

  it('makes no server while the bundle step is not done, whatever reaches the server step', async () => {
    const w = world();
    w.begin();
    const record = await drive(w, stepDone('network'));
    const unbundled = { ...record, steps: record.steps.map((s) => (s.key === 'bundle' ? { ...s, status: 'waiting' as const } : s)) };
    expect(await attempt(unbundled, 'server-1', w.deps)).toMatchObject({ status: 'refused', error: expect.stringContaining('the node bundle is not in the bucket') });
    expect(w.cloud.count('server', RUN)).toBe(0);
  });

  it('waits on a node that is not ready, registers nothing until every node is, and asks the steps in order', async () => {
    const w = world();
    const asked: string[] = [];
    let ready2 = false;
    Object.assign(w.deps, {
      nodeStart: {
        ...NODE_START_DONE,
        step: async (kind: NodeStartKind, record: RunRecord, key: string): Promise<NodeStepAnswer> => {
          asked.push(key);
          return key === 'ready-2' && !ready2 ? { waiting: 'server-2 has not answered ready yet' } : NODE_START_DONE.step(kind, record, key);
        },
      },
    });
    w.begin();
    const waiting = await drive(w, (r) => (r.steps.find((s) => s.key === 'ready-2')?.attempts ?? 0) >= 2);
    expect(waiting.steps.find((s) => s.key === 'ready-2')).toMatchObject({ status: 'waiting', error: 'server-2 has not answered ready yet' });
    expect(await attempt(waiting, 'register', w.deps)).toMatchObject({ status: 'refused', error: expect.stringContaining('the nodes are not all ready (ready-2)') });
    expect(w.registered).toEqual([]);
    ready2 = true;
    expect(runState(await drive(w))).toBe('done');
    expect(w.registered).toHaveLength(1);
    expect([...new Set(asked)]).toEqual(['bundle', 'secrets', 'ready-1', 'ready-2']);
  });
});

describe('what a server came up with, read before its firewall goes on', () => {
  const firewall1 = (w: ReturnType<typeof world>) => w.store.get(RUN)!.steps.find((s) => s.key === 'firewall-1')!;

  it('reads each interface against what the run asked for', () => {
    const pub = { type: 'public', families: ['IPv4'] };
    const priv = { type: 'private', network: 'net-1', families: ['IPv4'] };
    const util = { type: 'utility', families: ['IPv4'] };
    expect(interfacesInWords([pub, util, priv], 'net-1')).toBeUndefined();
    for (const odd of [
      [pub, { ...priv, network: 'net-2' }],
      [{ ...pub, families: ['IPv4', 'IPv4'] }, priv],
      [pub, priv, { type: 'other', families: ['IPv4'] }],
      [pub, { ...priv, families: [] }],
      [priv],
    ]) expect(interfacesInWords(odd, 'net-1')).toMatch(/^the server's interfaces read .* net-1 and at most the one utility address/);
  });

  it('accepts the one utility interface every server has, and finishes, each server made at its own private address and read back there', async () => {
    const w = world();
    w.cloud.extraInterfaces = [{ type: 'utility', network: 'utility-net', families: ['IPv4'] }];
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    const ids = ['server-1', 'server-2'].map((k) => record.steps.find((s) => s.key === k)!.id!);
    expect(ids.map((id) => w.cloud.privateAddress.get(id))).toEqual([1, 2].map((n) => privateAddressOf(w.cloud.privateCidr!, n)));
  });

  it('stops at the firewall when a server\'s private interface reads another address than the one it was made at', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('server-2'));
    const id = w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')!.id!;
    w.cloud.privateAddress.set(id, '10.99.0.7');
    await drive(w);
    expect(firewall1(w)).toMatchObject({ status: 'refused', error: expect.stringContaining(`on the run's private network ${w.store.get(RUN)!.steps.find((s) => s.key === 'network')!.id} at ${privateAddressOf(w.cloud.privateCidr!, 1)}`) });
    expect(firewall1(w).error).toContain('10.99.0.7');
  });

  /** The rules every server of the run carries after a refusal at its first firewall step. */
  const rulesOnEveryServer = (w: ReturnType<typeof world>) => {
    const servers = w.store.get(RUN)!.steps.filter((s) => s.key.startsWith('server-')).map((s) => s.id!);
    expect(servers).toHaveLength(2);
    for (const id of servers) expect(w.cloud.firewalls.get(id)).toEqual(NODE_FIREWALL);
    expect(firewall1(w).error).toContain('its firewall is set and read back');
    expect(w.registered).toEqual([]);
  };

  for (const [what, extra] of [
    ['a second private network', [{ type: 'private', network: 'someone-elses', families: ['IPv4'] }]],
    ['an IPv6 public address', [{ type: 'public', families: ['IPv6'] }]],
    ['two utility interfaces', [{ type: 'utility', families: ['IPv4'] }, { type: 'utility', families: ['IPv4'] }]],
  ] as const) it(`stops at the firewall, naming what it read, on ${what}: the rules are set and read back on every server first`, async () => {
    const w = world();
    w.cloud.extraInterfaces = [...extra];
    w.begin();
    await drive(w);
    expect(firewall1(w)).toMatchObject({ status: 'refused', error: expect.stringMatching(/^the server's interfaces read .*: the run asks for exactly one public IPv4 address/) });
    rulesOnEveryServer(w);
  });

  for (const [what, flag, words] of [
    ['reads not encrypted', 'unencryptedDisks', 'reads not encrypted'],
    ['does not say whether it is encrypted', 'disksSayNoEncryption', 'does not say whether it is encrypted'],
  ] as const) it(`stops at the firewall when the server's disk ${what}: the rules are set and read back on every server first`, async () => {
    const w = world();
    w.cloud[flag] = true;
    w.begin();
    await drive(w);
    expect(firewall1(w)).toMatchObject({ status: 'refused', error: expect.stringContaining(words) });
    rulesOnEveryServer(w);
  });

  it('is done on a read showing the rules set, never on the set\'s answer: a read showing others is a failed attempt, and the next sets them again', async () => {
    const w = world();
    w.cloud.firewallReadsOther = true;
    w.begin();
    const record = await drive(w, (r) => (r.steps.find((s) => s.key === 'firewall-1')?.attempts ?? 0) >= 2);
    expect(record.steps.find((s) => s.key === 'firewall-1')).toMatchObject({ status: 'waiting', error: expect.stringContaining('firewall shows other rules than were set: server-1 runs without its firewall until the next attempt sets it') });
    expect(w.registered).toEqual([]);
    w.cloud.firewallReadsOther = false;
    expect(runState(await drive(w))).toBe('done');
  });

  it('each server create carries the boot data the node-start seam fills for its node, from public values only, and nothing is registered before every server\'s rules read back', async () => {
    const w = world();
    const specs: ResourceSpec[] = [];
    const registeredWhen: number[] = [];
    const { create } = w.deps.provider;
    const { register } = w.deps;
    Object.assign(w.deps, {
      provider: { ...w.deps.provider, create: async (spec: ResourceSpec) => (specs.push(spec), create(spec)) },
      register: async (input: Parameters<typeof register>[0]) => (registeredWhen.push(w.cloud.firewalls.size), register(input)),
    });
    w.begin();
    const record = await drive(w);
    expect(runState(record)).toBe('done');
    const servers = specs.filter((x) => x.kind === 'server');
    expect(servers.map((x) => x.name)).toEqual([resourceName(RUN, 'server-1'), resourceName(RUN, 'server-2')]);
    const endpoint = record.steps.find((s) => s.key === 'storage')!.outcome!;
    for (const spec of servers) {
      expect(JSON.parse(spec.userData!)).toEqual({
        regionId: 'eu-test', nodeId: spec.name, bundle: form.nodeBundle!, bucketEndpoint: endpoint, bucketRegion: 'region-1',
        bucket: resourceName(RUN, 'bucket'), fleetPrefix: 'fleet', deployPublicKey: DEPLOY_PUBLIC_KEY, privateCidr: w.cloud.privateCidr!, ntpServers: ['192.0.2.123'],
      });
      // The bucket's region is the storage's own, as a read of it names it, never the zone the servers run in.
      expect(form.zone).not.toBe('region-1');
      expect(spec.userData).not.toContain(TOKEN);
      for (const { secret } of w.vault.keys.values()) expect(spec.userData).not.toContain(secret);
    }
    for (const spec of specs.filter((x) => x.kind !== 'server')) expect(spec.userData).toBeUndefined();
    expect(registeredWhen).toEqual([2]);
  });

  it('a server create retried after a failure or a lost answer sends the same boot data', async () => {
    const w = world();
    const specs: ResourceSpec[] = [];
    const { create } = w.deps.provider;
    Object.assign(w.deps, { provider: { ...w.deps.provider, create: async (spec: ResourceSpec) => (specs.push(spec), create(spec)) } });
    w.cloud.failOnce.add(`create:${resourceName(RUN, 'server-1')}`);
    w.cloud.loseAnswer.add(resourceName(RUN, 'server-2'));
    w.begin();
    expect(runState(await drive(w))).toBe('done');
    expect(w.cloud.failOnce.size).toBe(0);
    expect(w.cloud.loseAnswer.size).toBe(0);
    for (const key of ['server-1', 'server-2']) {
      const sent = new Set(specs.filter((x) => x.name === resourceName(RUN, key)).map((x) => x.userData));
      expect(sent.size, key).toBe(1);
    }
    expect(specs.filter((x) => x.name === resourceName(RUN, 'server-1'))).toHaveLength(2);
    expect(w.cloud.duplicates).toEqual([]);
  });

  it('refuses at the check, before anything is made, a provider stating no private range or no time server; a run stored before the form named a bundle refuses at its first server, and so does a storage read naming no region', async () => {
    for (const [lacking, words] of [['range', 'states no private network range'], ['time', 'states no time server']] as const) {
      const w = world();
      if (lacking === 'range') w.cloud.privateCidr = undefined;
      else w.cloud.udpReplySources = { resolvers: ['192.0.2.53'], ntp: [] };
      Object.assign(w.deps, { provider: guardedProvider(w.cloud.as(TOKEN), TOKEN) });
      w.begin();
      const record = await drive(w);
      expect(record.steps.find((s) => s.key === 'check'), lacking).toMatchObject({ status: 'refused', error: expect.stringMatching(new RegExp(`${words}.*This provider cannot make a region until it states one; undo this run\\.$`)) });
      expect(w.cloud.resources, lacking).toEqual([]);
    }

    const unnamed = world();
    unnamed.begin();
    await drive(unnamed, stepDone('network'));
    for (const r of unnamed.cloud.resources) if (r.kind === 'storage') delete (r as { region?: string }).region;
    const halted = await drive(unnamed);
    expect(halted.steps.find((s) => s.key === 'server-1')).toMatchObject({ status: 'refused', error: expect.stringContaining('names no region') });
    expect(unnamed.cloud.resources.filter((r) => r.kind === 'server')).toEqual([]);

    const old = world();
    old.begin();
    const { nodeBundle: _, ...bare } = form;
    const before = await drive(old, stepDone('network'));
    old.store.set(RUN, { ...before, form: bare });
    const ended = await drive(old);
    expect(ended.steps.find((s) => s.key === 'server-1')).toMatchObject({ status: 'refused', error: expect.stringMatching(/names no node bundle .*Undo this run and plan it again, naming a bundle\.$/) });
    expect(old.cloud.resources.filter((r) => r.kind === 'server')).toEqual([]);
  });

  it('a firewall set that fails is reported in words and attempted again before anything else is done with the server', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('server-2'));
    const failing: CloudProvider = { ...w.provider, setFirewall: async () => { throw new ProviderError('http-503'); } };
    const step = await attempt(w.store.get(RUN)!, 'firewall-1', { ...w.deps, provider: failing });
    expect(step).toMatchObject({ status: 'waiting', error: expect.stringContaining('server-1 runs without its firewall until the next attempt sets it, or an undo removes it') });
  });
});

describe('which steps an undo counts as open (F, G)', () => {
  // Settled only when the record proves it: never began a create, done, found and dealt with, or looked up and absent
  // through the settle time. Every record here is the one the run (or an undo) wrote against the fake, never typed in,
  // save the last row: a damaged record, which the code must answer in words too.
  const STORAGE = resourceName(RUN, 'storage');
  const toStorage = async (w: World) => {
    w.begin();
    await drive(w, stepDone('check'));
  };
  /** Advance the stored record once, the clock moving `ms` after. */
  const step = async (w: World, ms = 1_000, deps: RunDeps = w.deps) => {
    await advance(w.store.get(RUN)!, deps);
    w.clock.t += ms;
  };
  const STATES: [string, (w: World) => Promise<void>, boolean][] = [
    ['never tried', toStorage, false],
    ['failed before any create (its list failed)', async (w) => {
      await toStorage(w);
      w.cloud.failOnce.add('list:storage');
      await step(w);
    }, false],
    ['creating (the process ended mid-create)', async (w) => {
      await toStorage(w);
      // The create never answers: the run is left where the process ended, its `creating` record stored.
      void advance(w.store.get(RUN)!, { ...w.deps, provider: { ...w.provider, create: () => new Promise<never>(() => undefined) } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }, true],
    ['uncertain, not yet absent from enough lists', async (w) => {
      await toStorage(w);
      w.cloud.failOnce.add(`create:${STORAGE}`);
      await step(w);
      await step(w);
    }, true],
    ['uncertain, absent from enough lists, then the settle time passed', async (w) => {
      await toStorage(w);
      w.cloud.failOnce.add(`create:${STORAGE}`);
      for (let i = 0; i <= SETTLE.lists; i++) await step(w);
    }, false],
    ['refused at the cap', async (w) => {
      await toStorage(w);
      w.cloud.failAlways.add(`create:${STORAGE}`);
      await drive(w);
      // The refusal keeps when the last create began: an undo waits out the settle time as for any other unsure step.
      w.stop();
      await expect(w.undoing(w.undoDeps(NEW_TOKEN), { acceptUnaccounted: true })).rejects.toThrow(/may still show what it made until/);
    }, true],
    ['refused without a create (the check refused)', async (w) => {
      w.live.push(OTHER);
      w.begin();
      await drive(w);
    }, false],
    ['done', async (w) => {
      w.begin();
      await drive(w, stepDone('storage'));
    }, false],
    ['found and dealt with by an earlier undo', async (w) => {
      await toStorage(w);
      w.cloud.failOnce.add(`create:${STORAGE}`);
      await step(w);
      w.stop();
      w.clock.t += 2 * SETTLE.ms;
      w.cloud.plant({ kind: 'storage', id: 'st-0', name: STORAGE, labels: { [RUN_LABEL]: RUN } });
      expect(await w.undoing(w.undoDeps(), { deleteBucket: true })).toMatchObject({ accounted: ['storage'], remaining: [] });
    }, false],
    ['damaged: uncertain and registering with no since', async (w) => {
      const started = startRun(RUN, form);
      const damaged = (s: StepRecord): StepRecord =>
        s.key === 'storage' ? { key: s.key, status: 'uncertain', attempts: 1, failedCreates: 1, absentLists: 0 }
        : s.key === 'register' ? { key: s.key, status: 'registering', attempts: 1 } : s;
      w.store.set(RUN, { ...started, account: 'account-1', steps: started.steps.map(damaged) });
    }, true],
  ];
  for (const [state, reach, open] of STATES) {
    for (const listed of [true, false]) {
      it(`${state}, ${listed ? 'listed' : 'not listed'}: ${open ? 'open' : 'settled'}`, async () => {
        const w = world();
        await reach(w);
        const record = w.stop();
        w.clock.t += 2 * SETTLE.ms;
        expect(stepOpen(record.steps.find((s) => s.key === 'storage')!, new Date(w.clock.t), SETTLE)).toBe(open);
        const made = w.cloud.count('storage', RUN) > 0;
        if (listed && !made) w.cloud.plant({ kind: 'storage', id: 'st-1', name: STORAGE, labels: { [RUN_LABEL]: RUN } });
        if (!listed && made) for (const r of await w.provider.labelled('storage', RUN)) await w.provider.remove('storage', r.id);
        const deps = w.undoDeps(NEW_TOKEN);
        if (open && !listed) await expect(w.undoing(deps, { deleteBucket: true })).rejects.toThrow(/may have made something no list shows/);
        const out = await w.undoing(deps, { deleteBucket: true, acceptUnaccounted: true });
        expect(out).toMatchObject({
          unaccounted: open && !listed ? ['storage'] : [],
          accounted: open && listed ? ['storage'] : [],
          token: open && !listed ? 'not-revoked' : 'revoked',
        });
        expect(w.cloud.count('storage', RUN)).toBe(0);
      });
    }
  }
});

describe('undo', () => {
  const finished = async () => {
    const w = world();
    w.begin();
    await drive(w);
    w.stop();
    w.registry.regions.clear(); // the region taken out of the registry first, as removing a region does
    return w;
  };
  it('is refused on a run that is not stopped and on a token expiry gone or over a day away; a stopped run makes nothing more (finding 2)', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('network'));
    await expect(w.undoing(w.undoDeps())).rejects.toThrow(/not stopped/);
    const stopped = w.stop();
    expect(await advance(stopped, w.deps)).toBe(stopped);
    for (const hours of [-1, 25]) {
      await expect(w.undoing(w.undoDeps(), { tokenExpiresAt: new Date(w.clock.t + hours * 3600_000).toISOString() })).rejects.toThrow(/when the token expires/);
    }
    const out = await w.undoing(w.undoDeps(), { deleteBucket: true });
    expect(out).toMatchObject({ failed: [], remaining: [], left: [], token: 'revoked' });
    expect(counts(w.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));
    expect(w.registered).toEqual([]);
  });

  it('names an interface the run did not ask for, read before the server goes, and removes the server all the same', async () => {
    const w = world();
    w.cloud.extraInterfaces = [{ type: 'private', network: 'someone-elses', families: ['IPv4'] }];
    w.begin();
    await drive(w);
    w.stop();
    const out = await w.undoing(w.undoDeps(), { deleteBucket: true });
    const named = (n: number) => ({ id: expect.any(String), name: resourceName(RUN, `server-${n}`), words: expect.stringMatching(/^the server's interfaces read .*private on someone-elses.*: what it connects to is not the run's and is not removed$/) });
    expect(out.interfaces).toEqual([named(1), named(2)]);
    expect(out.removed.filter((r) => r.kind === 'server')).toHaveLength(2);
    expect(out).toMatchObject({ failed: [], remaining: [] });
  });

  it('removes a server whose interfaces cannot be read, and says they were not read', async () => {
    const w = await finished();
    for (const s of w.store.get(RUN)!.steps.filter((x) => x.key.startsWith('server-'))) w.cloud.failAlways.add(`list:interfaces-${s.id}`);
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.interfaces).toEqual([expect.objectContaining({ words: expect.stringContaining('could not be read before its removal') }), expect.objectContaining({ words: expect.stringContaining('could not be read before its removal') })]);
    expect(out.removed.filter((r) => r.kind === 'server')).toHaveLength(2);
  });

  it('waits out a step that may have made something, then looks again on every undo and revokes once it is accounted for (finding 3, B)', async () => {
    const w = world();
    w.begin();
    await advance(await drive(w, stepDone('network')), (w.cloud.listLag = 14, w.cloud.loseAnswer.add(resourceName(RUN, 'server-1')), w.deps));
    w.stop();
    await expect(w.undoing(w.undoDeps(), { deleteBucket: true })).rejects.toThrow(/may still show what it made until/);
    w.clock.t += SETTLE.ms;
    await expect(w.undoing(w.undoDeps(), { deleteBucket: true })).rejects.toThrow(/confirm the undo without them/);
    const first = await w.undoing(w.undoDeps(), { deleteBucket: true, acceptUnaccounted: true });
    expect(first).toMatchObject({ unaccounted: ['server-1'], token: 'not-revoked', tokenExpiresAt: new Date(w.clock.t + 3600_000).toISOString() });
    expect(w.cloud.revoked.size).toBe(0);
    // The list catches up: the next undo looks first, so it needs no acceptance; it finds the server, removes it with its disk and its network, and revokes.
    const second = await w.undoing(w.undoDeps(), { deleteBucket: true });
    expect(second).toMatchObject({ accounted: ['server-1'], unaccounted: [], failed: [], remaining: [], token: 'revoked' });
    expect(second.removed.map((r) => r.kind)).toEqual(['server', 'disk', 'network']);
    expect(w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')).toMatchObject({ accounted: true });
    expect(counts(w.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));
  });

  it('keeps the token while a step is unaccounted for, and revokes it anyway only when asked, saying which (B)', async () => {
    const w = world();
    w.begin();
    // The bucket is made, its answer lost, and no list shows it within these undos.
    await advance(await drive(w, stepDone('storage')), (w.cloud.listLag = 100, w.cloud.loseAnswer.add(resourceName(RUN, 'bucket')), w.deps));
    w.stop();
    w.clock.t += SETTLE.ms;
    const kept = await w.undoing(w.undoDeps(), { acceptUnaccounted: true });
    expect(kept).toMatchObject({ unaccounted: ['bucket'], failed: [], remaining: [], token: 'not-revoked' });
    const revoked = await w.undoing(w.undoDeps(), { acceptUnaccounted: true, revokeAnyway: true });
    expect(revoked).toMatchObject({ unaccounted: ['bucket'], token: 'revoked' });
    expect(revoked.tokenExpiresAt).toBeUndefined();
    expect(w.cloud.count('bucket', RUN)).toBe(1); // what the person accepted may remain, and does: in the kept storage
  });

  describe('a disk without the run\'s labels never keeps a paid server the run made', () => {
    const disks = (w: ReturnType<typeof world>) => w.cloud.resources.filter((r) => r.kind === 'disk');

    it('removes each server with the disks its create named, by id, when no list shows their labels', async () => {
      const w = world();
      w.cloud.unlabelledDisks = true;
      w.begin();
      await drive(w);
      w.stop();
      w.registry.regions.clear();
      expect(disks(w)).toHaveLength(2);
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(out).toMatchObject({ failed: [], remaining: [], left: [], token: 'revoked', leftInWords: 'Nothing billed is left.' });
      expect(out.removed.filter((r) => r.kind === 'disk')).toHaveLength(2);
      expect(disks(w)).toEqual([]);
      expect(w.cloud.resources.filter((r) => r.kind === 'server')).toEqual([]);
    });

    it('keeps an attached disk the run did not make, names it with what it costs, and removes the server anyway', async () => {
      const w = await finished();
      const server = w.cloud.resources.find((r) => r.kind === 'server')!;
      w.cloud.plant({ kind: 'disk', id: 'disk-data', name: 'data', labels: {}, parent: server.id, sizeGb: 100 });
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(w.cloud.resources.filter((r) => r.kind === 'server')).toEqual([]);
      expect(out.left).toEqual([expect.objectContaining({ id: 'disk-data', reason: expect.stringContaining('not made with it: kept') })]);
      // 100 GB at 0.0001 an hour, 672 hours.
      expect(out).toMatchObject({ failed: [], leftMonthly: '6.72', currency: 'EUR', leftInWords: 'Left: disk data (100 GB), 6.72 EUR a month excl. tax until removed.' });
      expect(disks(w).map((d) => d.id)).toEqual(['disk-data']);
    });

    it('removes the run\'s disk but keeps a backup a person made of it, naming it as one that may still cost money, with no sum', async () => {
      const w = world();
      w.cloud.unlabelledDisks = true;
      w.begin();
      await drive(w);
      w.stop();
      w.registry.regions.clear();
      const disk = disks(w)[0]!;
      w.cloud.resources.splice(w.cloud.resources.indexOf(disk), 1, { ...disk, backups: ['backup-kept-by-a-person'] });
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(disks(w)).toEqual([]);
      expect(out.left).toEqual([expect.objectContaining({ id: 'backup-kept-by-a-person', reason: expect.stringContaining('a backup is kept') })]);
      expect(out.leftInWords).toBe(`Kept backups, which may still cost money (their price is not read): backup-kept-by-a-person of ${disk.name}.`);
      expect(out.leftMonthly).toBeUndefined();
      expect(out.keptBackups).toEqual([{ id: 'backup-kept-by-a-person', of: disk.name }]);

      // A later undo reads it again by id, names it while it is there, and drops it once a read says it is gone.
      w.cloud.plant({ kind: 'disk', id: 'backup-kept-by-a-person', name: 'a backup', labels: {}, usage: 'backup', sizeGb: 100 });
      const again = await w.undoing(w.undoDeps('a-later-token'), { earlierBackups: out.keptBackups });
      expect(again.left).toEqual([expect.objectContaining({ id: 'backup-kept-by-a-person', name: `backup-kept-by-a-person of ${disk.name}`, reason: expect.stringContaining('an earlier undo kept') })]);
      expect(again).toMatchObject({ keptBackups: out.keptBackups, token: 'revoked' });
      w.cloud.resources.splice(w.cloud.resources.findIndex((r) => r.id === 'backup-kept-by-a-person'), 1);
      const gone = await w.undoing(w.undoDeps('a-third-token'), { earlierBackups: again.keptBackups });
      expect(gone).toMatchObject({ left: [], keptBackups: [], leftInWords: expect.not.stringContaining('backup') });
    });

    it('keeps naming a backup an earlier undo kept when it cannot be read again, and does not hold the token back for it', async () => {
      const w = await finished();
      w.cloud.failAlways.add('list:disk-backup-1');
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true, earlierBackups: [{ id: 'backup-1', of: 'a-disk' }] });
      expect(out.left).toEqual([expect.objectContaining({ id: 'backup-1', reason: expect.stringContaining('could not be read again') })]);
      expect(out).toMatchObject({ keptBackups: [{ id: 'backup-1', of: 'a-disk' }], failed: [], token: 'revoked' });
    });

    it('touches no noted disk when the server list fails: no server is known gone, and the undo is unfinished', async () => {
      const w = await finished();
      const deps = w.undoDeps(NEW_TOKEN);
      // A finished run has no open step to look for, so the first server list is the one that finds the servers to remove.
      let serverLists = 0;
      const failing: typeof deps = { ...deps, provider: { ...deps.provider, labelled: async (kind, runId) => {
        if (kind === 'server' && ++serverLists === 1) throw new ProviderError('http-503');
        return deps.provider.labelled(kind, runId);
      }, diskOf: async (id) => { throw new Error(`disk ${id} read`); } } };
      const out = await w.undoing(failing, { acceptUnaccounted: true });
      expect(disks(w)).toHaveLength(2);
      expect(out.left.filter((l) => l.kind === 'disk')).toEqual([]);
      expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: 'server', id: '(list)' })]) });
    });

    it('never deletes a template a create answer named among its disks: read before the delete, it is not a plain disk, so it is kept and named', async () => {
      const w = world();
      w.cloud.plant({ kind: 'disk', id: 'template-1', name: 'Ubuntu Server', labels: {}, usage: 'other', sizeGb: 4 });
      w.cloud.answerAlso = ['template-1'];
      w.begin();
      await drive(w);
      w.stop();
      w.registry.regions.clear();
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(disks(w).map((d) => d.id)).toEqual(['template-1']);
      expect(out.left).toEqual([expect.objectContaining({ id: 'template-1', reason: expect.stringContaining('not a plain disk') })]);
      expect(out.leftInWords).toBe('Left: disk Ubuntu Server (4 GB), 0.2688 EUR a month excl. tax until removed.');
    });

    it('keeps a noted disk renamed since the run made it, and one it cannot read, naming each', async () => {
      const w = world();
      w.cloud.unlabelledDisks = true;
      w.begin();
      await drive(w);
      w.stop();
      w.registry.regions.clear();
      const [first, second] = disks(w);
      (first as { name: string }).name = 'renamed-by-a-person';
      w.cloud.failOnce.add(`list:disk-${second!.id}`);
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(disks(w).map((d) => d.id).sort()).toEqual([first!.id, second!.id].sort());
      expect(out.left.map((l) => [l.id, l.reason])).toEqual(expect.arrayContaining([
        [first!.id, expect.stringContaining('is named renamed-by-a-person now')],
        [second!.id, expect.stringContaining('could not be read')],
      ]));
      expect(out.leftInWords).toMatch(/^Left: disk renamed-by-a-person \(50 GB\), disk .* \(50 GB\), 6\.72 EUR a month excl\. tax until removed\.$/);
      // A later undo reads the unread one, finds it is the run's, and removes it.
      const again = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(again.removed.map((r) => r.id)).toEqual([second!.id]);
    });

    it('keeps the disk of a server found by label and name whose disk shows no label: not noted, so kept and named, and the server goes', async () => {
      const w = world();
      w.cloud.unlabelledDisks = true;
      w.cloud.listLag = 2;
      w.cloud.loseAnswer.add(resourceName(RUN, 'server-1'));
      w.begin();
      await drive(w);
      // Its disk's encryption cannot be read without its id, so the run stops at its firewall.
      expect(w.store.get(RUN)!.steps.find((s) => s.key === 'firewall-1')).toMatchObject({ status: 'refused', error: expect.stringContaining('named no disk') });
      for (const step of w.store.get(RUN)!.steps.filter((s) => s.key.startsWith('server-'))) expect(w.cloud.firewalls.get(step.id!)).toEqual(NODE_FIREWALL);
      w.stop();
      w.registry.regions.clear();
      // The run stopped early: let the lists pass that the fake hides a new server from.
      for (let i = 0; i < 3; i++) await w.provider.labelled('server', RUN);
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(w.cloud.resources.filter((r) => r.kind === 'server')).toEqual([]);
      expect(out.left).toEqual([expect.objectContaining({ name: diskName(resourceName(RUN, 'server-1')), reason: expect.stringContaining('not made with it') })]);
      expect(out.leftInWords).toBe(`Left: disk ${diskName(resourceName(RUN, 'server-1'))} (50 GB), 3.36 EUR a month excl. tax until removed.`);
      expect(disks(w)).toHaveLength(1);
    });
  });

  it('asks about the run\'s own region, never one the caller names (finding 4)', async () => {
    const w = await finished();
    const asked: string[] = [];
    const total = w.cloud.resources.length;
    await expect(w.undoing({ ...w.undoDeps(NEW_TOKEN), serves: async (id) => (asked.push(id), true) })).rejects.toBeInstanceOf(UndoRefused);
    expect(asked).toEqual(['eu-test']);
    expect(w.cloud.resources).toHaveLength(total);
  });

  it('refuses while the registry holds the region the run registered, though the run never finished: the revoke step keeps failing (D)', async () => {
    const w = world();
    w.begin();
    w.cloud.failAlways.add('revoke');
    const record = await drive(w, (r) => stepDone('register')(r) && (r.steps.find((s) => s.key === 'revoke')?.attempts ?? 0) >= 2);
    expect(runState(record)).toBe('running');
    w.stop();
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).rejects.toThrow(/registry holds region eu-test as run .* registered it: .* remove the region instead/);
    w.registry.down = true;
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).rejects.toThrow(/registry could not be read/);
    expect(w.cloud.count('server', RUN)).toBe(2);
  });

  it('asks the registry whatever the register step says: unreadable, an undo of a run stopped before it stops too', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('server-1'));
    w.stop();
    w.registry.down = true;
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).rejects.toThrow(/registry could not be read/);
    expect(w.cloud.count('server', RUN)).toBe(1);
    w.registry.down = false;
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).resolves.toMatchObject({ remaining: [] });
  });

  it('writes registering down before the registry: a stop stored first registers nothing; a stop after it is settled by what the registry says (D)', async () => {
    // The stop lands first: the registering write is refused, so register is never called.
    const first = world();
    first.begin();
    await drive(first, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
    const read = first.store.get(RUN)!;
    first.stop();
    await expect(advance(read, first.deps)).rejects.toBeInstanceOf(RecordChanged);
    expect(first.registered).toEqual([]);

    // The stop lands while the registry is written: the record says registering, and undo asks the registry.
    const w = world();
    w.begin();
    await drive(w, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
    const writing = { ...w.deps, register: async (input: Parameters<RunDeps['register']>[0]) => (w.stop(), w.deps.register(input)) };
    await expect(advance(w.store.get(RUN)!, writing)).rejects.toBeInstanceOf(RecordChanged);
    expect(w.registered).toHaveLength(1);
    expect(w.store.get(RUN)!.steps.find((s) => s.key === 'register')).toMatchObject({ status: 'registering' });
    await expect(w.undoing(w.undoDeps())).rejects.toThrow(/may still be writing the fleet registry until/);
    w.clock.t += SETTLE.ms;
    await expect(w.undoing(w.undoDeps())).rejects.toThrow(/remove the region instead/);

    // A registry write that failed (or a process that ended before it): the registry does not hold it, so undo settles the step and goes on.
    const crashed = world();
    crashed.begin();
    await drive(crashed, (r) => r.steps.find((s) => s.status !== 'done')?.key === 'register');
    const failing = { ...crashed.deps, register: async () => { throw new Error('connection reset'); } };
    const after = await advance(crashed.store.get(RUN)!, failing);
    expect(after.steps.find((s) => s.key === 'register')).toMatchObject({ status: 'registering' });
    crashed.stop();
    crashed.clock.t += SETTLE.ms;
    const out = await crashed.undoing(crashed.undoDeps(), { deleteBucket: true });
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(crashed.store.get(RUN)!.steps.find((s) => s.key === 'register')).toMatchObject({ status: 'waiting', error: expect.stringMatching(/does not hold the region/) });
    expect(counts(crashed.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));
  });

  it('removes only what carries the run\'s exact label AND a name it gave, and reports a labelled stranger; keeps the bucket unless asked', async () => {
    const w = await finished();
    w.cloud.plant({ kind: 'server', id: 'neighbour', name: resourceName(NEIGHBOUR, 'server-1'), labels: { [RUN_LABEL]: NEIGHBOUR } });
    w.cloud.plant({ kind: 'network', id: 'stranger', name: resourceName(RUN, 'network'), labels: {} });
    w.cloud.plant({ kind: 'server', id: 'someone-elses-db', name: 'someone-elses-db', labels: { [RUN_LABEL]: RUN } });
    const out = await w.undoing(w.undoDeps(NEW_TOKEN));
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    // The network under the run's name without its label is a look-alike: named as unlabelled, never removed.
    expect(out.left).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'someone-elses-db', reason: expect.stringMatching(/not a name the run gave/) }),
      expect.objectContaining({ id: 'stranger', reason: expect.stringMatching(/^unlabelled: /) }),
    ]));
    expect(out.left).toHaveLength(2);
    expect(out.kept.map((r) => r.kind)).toEqual(['storage', 'bucket']);
    expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1, user: 0, 'access-key': 0, network: 0, disk: 0 });
    expect(w.cloud.resources.map((r) => r.id)).toEqual(expect.arrayContaining(['neighbour', 'stranger', 'someone-elses-db']));
  });

  it('removes the run\'s server with a disk that is not the run\'s attached, keeping that disk, and removes the run\'s own detached disk (C)', async () => {
    const w = await finished();
    const [server1, server2] = ['server-1', 'server-2'].map((k) => w.store.get(RUN)!.steps.find((s) => s.key === k)!.id!);
    w.cloud.plant({ kind: 'disk', id: 'their-disk', name: 'their-data', labels: {}, parent: server1 });
    // server-2 was removed by hand earlier; its disk stayed, detached, under the run's label.
    await w.cloud.as('a-person-token').stopServer(server2!);
    await w.cloud.as('a-person-token').remove('server', server2!);
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.left.map((l) => l.id)).toEqual(['their-disk']);
    expect(out.removed.filter((r) => r.kind === 'disk').map((r) => r.name).sort()).toEqual([diskName(resourceName(RUN, 'server-1')), diskName(resourceName(RUN, 'server-2'))].sort());
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(w.cloud.resources.map((r) => r.id)).toEqual(['their-disk']);
  });

  it('still leaves a server with a foreign disk attached when the server is the run\'s by label and name only, not by the id it recorded (C)', async () => {
    const w = await finished();
    const server1 = w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')!.id!;
    const record = w.store.get(RUN)!;
    w.store.set(RUN, { ...record, steps: record.steps.map((s) => (s.key === 'server-1' ? { ...s, id: 'another-id' } : s)) });
    w.cloud.plant({ kind: 'disk', id: 'their-disk', name: 'their-data', labels: {}, parent: server1 });
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.left.map((l) => l.id).sort()).toEqual([server1, 'their-disk'].sort());
    expect(out.leftInWords).toMatch(/^Left: server .* \(2xCPU-4GB\), disk .*, disk their-data \(50 GB\), .* EUR a month excl\. tax until removed\.$/);
    expect(out).toMatchObject({ token: 'not-revoked' });
  });

  it('removes only the users the run made: a person\'s user or bucket in the run\'s storage is left, and so is the storage (C)', async () => {
    const w = await finished();
    const storage = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
    w.cloud.plant({ kind: 'user', id: 'person', name: 'a-person', labels: {}, parent: storage });
    w.cloud.plant({ kind: 'bucket', id: 'their-bucket', name: 'their-files', labels: {}, parent: storage });
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    const bucketId = w.store.get(RUN)!.steps.find((s) => s.key === 'bucket')!.id!;
    // The run's bucket goes on its own, and with its storage staying no read can prove it gone: named, and the person's to accept.
    expect(out.left.map((l) => l.id).sort()).toEqual(['person', storage, 'their-bucket', `${bucketId}:unproved`].sort());
    expect(out.left).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('there is no read of one bucket') }));
    expect(out.removed.map((r) => r.kind).sort()).toEqual(['bucket', 'disk', 'disk', 'network', 'server', 'server', 'user', 'user']);
    expect(out).toMatchObject({ failed: [], remaining: [], unaccounted: ['bucket'], token: 'not-revoked' });
    // The bucket's create was known and the bucket removed: no create is unknown, and the storage kept is priced.
    expect(out.leftInWords).not.toContain('not known');
    expect(out.leftInWords).toMatch(/EUR a month/);
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true, acceptUnaccounted: true, revokeAnyway: true })).toMatchObject({ token: 'revoked' });
    expect(w.cloud.resources.map((r) => r.id).sort()).toEqual(['person', storage, 'their-bucket'].sort());
  });

  it('names any backups of a removed disk when the read before its delete does not list them', async () => {
    const w = await finished();
    w.cloud.disksReadWithoutBackups = true;
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.left.filter((l) => l.name.startsWith('any backups of '))).toHaveLength(2);
    expect(out.leftInWords).toMatch(/^Kept backups, which may still cost money \(their price is not read\): any backups of /);
  });

  it('accounts what the storage held as gone on the storage\'s own 404, whatever a list says; the list that failed still keeps the token', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('bucket'));
    const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
    await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
    w.clock.t += SETTLE.ms;
    const deps = w.undoDeps(NEW_TOKEN);
    // The user's delete answers and does nothing at first, so only the storage's going could account it: the
    // delete lands late, just before the storage's (a storage holding a user is never removed). The third
    // storage list is the one after the storage's delete (the first finds the open steps, the second removes).
    let storageLists = 0;
    const failing: typeof deps = { ...deps, provider: { ...deps.provider,
      remove: async (kind, id) => {
        if (kind === 'user' && w.cloud.resources.find((r) => r.id === id)?.name === resourceName(RUN, 'user-nodes')) return;
        if (kind === 'storage') for (const u of w.cloud.resources.filter((r) => r.kind === 'user' && r.parent === id)) w.cloud.resources.splice(w.cloud.resources.indexOf(u), 1);
        return deps.provider.remove(kind, id);
      },
      labelled: async (kind, runId) => {
        if (kind === 'storage' && ++storageLists === 3) throw new ProviderError('http-503');
        return deps.provider.labelled(kind, runId);
      },
    } };
    const out = await w.undoing(failing, { acceptUnaccounted: true, deleteBucket: true });
    expect(w.cloud.count('storage', RUN)).toBe(0);
    expect(out.accounted).toContain('user-nodes');
    expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: 'storage', id: '(list)' })]) });
  });

  it('finishes on a later undo once a user whose delete was slow is gone, with no acceptance: a read by its name under the storage\'s id answers 404', async () => {
    const w = world();
    w.begin();
    await drive(w, stepDone('bucket'));
    const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
    await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
    w.clock.t += SETTLE.ms;
    const deps = w.undoDeps(NEW_TOKEN);
    const slow: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => (kind === 'user' ? undefined : deps.provider.remove(kind, id)) } };
    const first = await w.undoing(slow);
    expect(first).toMatchObject({ unaccounted: ['user-nodes'], token: 'not-revoked' });
    expect(first.remaining.map((r) => r.name)).toContain(resourceName(RUN, 'user-nodes'));
    // The delete lands late.
    const user = w.cloud.resources.find((r) => r.kind === 'user' && r.name === resourceName(RUN, 'user-nodes'))!;
    w.cloud.resources.splice(w.cloud.resources.indexOf(user), 1);
    const second = await w.undoing(w.undoDeps(NEW_TOKEN));
    expect(second).toMatchObject({ accounted: ['user-nodes'], unaccounted: [], failed: [], token: 'revoked' });
  });

  describe('absence from a list is never proof (255, 233)', () => {
    /** A run stopped while its user step was open, whose first undo's user delete answered and did nothing. */
    const slowUser = async () => {
      const w = world();
      w.begin();
      await drive(w, stepDone('bucket'));
      const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
      await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
      w.clock.t += SETTLE.ms;
      const deps = w.undoDeps(NEW_TOKEN);
      const silent: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => (kind === 'user' ? undefined : deps.provider.remove(kind, id)) } };
      expect(await w.undoing(silent)).toMatchObject({ token: 'not-revoked', unaccounted: expect.arrayContaining(['user-nodes']) });
      return { w, deps };
    };
    const userStillNamed = (out: UndoOutcome) => {
      expect(out).toMatchObject({ token: 'not-revoked', unaccounted: expect.arrayContaining(['user-nodes']) });
      expect(out.accounted).not.toContain('user-nodes');
      expect(out.remaining.map((r) => r.name)).toContain(resourceName(RUN, 'user-nodes'));
    };

    it('the storage loses its label with the run\'s user in it: the user is read by its name under the storage\'s id, named, and the token stays', async () => {
      const { w, deps } = await slowUser();
      const storage = w.cloud.resources.find((r) => r.kind === 'storage')!;
      (storage as { labels: Record<string, string> }).labels = {};
      userStillNamed(await w.undoing(deps));
      expect(w.cloud.resources.some((r) => r.kind === 'user' && r.name === resourceName(RUN, 'user-nodes'))).toBe(true);
    });

    /** A run stopped while the create of `key` was in flight, its settle time passed. */
    const cutOffAt = async (before: string) => {
      const w = world();
      w.begin();
      await drive(w, stepDone(before));
      const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
      await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
      w.clock.t += SETTLE.ms;
      return w;
    };

    it('a run user in a second storage of the run is read under that storage, not answered by the first storage\'s 404', async () => {
      const w = await cutOffAt('bucket');
      w.cloud.plant({ kind: 'storage', id: 'st-copy', name: resourceName(RUN, 'storage'), labels: { [RUN_LABEL]: RUN } });
      w.cloud.plant({ kind: 'user', id: 'st-copy/user', name: resourceName(RUN, 'user-nodes'), labels: {}, parent: 'st-copy' });
      const deps = w.undoDeps(NEW_TOKEN);
      // The copy's user delete answers and does nothing; the recorded storage's user really goes.
      const silent: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => (id === 'st-copy/user' ? undefined : deps.provider.remove(kind, id)) } };
      const out = await w.undoing(silent);
      expect(out).toMatchObject({ token: 'not-revoked', failed: [] });
      expect(out.remaining.map((r) => r.id)).toContain('st-copy/user');
    });

    it('a user whose direct read fails is not accounted: failed is unknown, and the token stays', async () => {
      const w = await cutOffAt('bucket');
      const deps = w.undoDeps(NEW_TOKEN);
      const unread: typeof deps = { ...deps, provider: { ...deps.provider, userOf: async () => { throw new ProviderError('http-503'); } } };
      const out = await w.undoing(unread, { acceptUnaccounted: true });
      expect(out.accounted).not.toContain('user-nodes');
      expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: 'user', error: expect.stringMatching(/a direct read of it did not answer/) })]) });
    });

    it('a storage whose direct read fails settles nothing it held: failed is unknown, and the token stays', async () => {
      const w = await cutOffAt('storage');
      const deps = w.undoDeps(NEW_TOKEN);
      const unread: typeof deps = { ...deps, provider: { ...deps.provider, readById: async (kind, id) => {
        if (kind === 'storage') throw new ProviderError('http-503');
        return deps.provider.readById(kind, id);
      } } };
      const out = await w.undoing(unread, { acceptUnaccounted: true, deleteBucket: true });
      expect(out.accounted).not.toContain('bucket');
      expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: 'storage', error: expect.stringMatching(/a direct read of it did not answer/) })]) });
    });

    it('a cut-off bucket a list shows in the storage kept by choice is kept, like the storage: the keep-my-data undo ends with the token revoked', async () => {
      const w = await cutOffAt('storage');
      const out = await w.undoing(w.undoDeps(NEW_TOKEN));
      expect(out.kept.map((k) => k.kind).sort()).toEqual(['bucket', 'storage']);
      expect(out).toMatchObject({ accounted: expect.arrayContaining(['bucket']), unaccounted: [], failed: [], token: 'revoked' });
    });

    it('a cut-off bucket no list shows in the kept storage stays unknown: the token needs the person\'s acceptance', async () => {
      const w = await cutOffAt('storage');
      const storageId = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
      // A copy of the storage with a bucket of the same name: a bucket kept there says nothing of the recorded one.
      w.cloud.plant({ kind: 'storage', id: 'st-copy', name: resourceName(RUN, 'storage'), labels: { [RUN_LABEL]: RUN } });
      w.cloud.plant({ kind: 'bucket', id: 'st-copy/bucket', name: resourceName(RUN, 'bucket'), labels: {}, parent: 'st-copy' });
      const deps = w.undoDeps(NEW_TOKEN);
      const hidden: typeof deps = { ...deps, provider: { ...deps.provider, children: async (kind, parent) => (kind === 'bucket' && parent === storageId ? [] : deps.provider.children(kind, parent)) } };
      expect(await w.undoing(hidden, { acceptUnaccounted: true })).toMatchObject({ unaccounted: ['bucket'], token: 'not-revoked' });
    });

    it('a user list that leaves the user out once proves nothing: the direct read shows it, and the token stays', async () => {
      const { w, deps } = await slowUser();
      const late: typeof deps = { ...deps, provider: { ...deps.provider, children: async (kind, parent) => {
        const items = await deps.provider.children(kind, parent);
        return kind === 'user' ? items.filter((u) => u.name !== resourceName(RUN, 'user-nodes')) : items;
      } } };
      userStillNamed(await w.undoing(late));
    });

    /** A server step whose create answer was lost (no id), stopped there and settled. */
    const lostServer = async () => {
      const w = world();
      w.begin();
      await drive(w, stepDone('network'));
      const inFlight: CloudProvider = { ...w.provider, create: async (spec) => (w.stop(), w.provider.create(spec)) };
      await expect(advance(w.store.get(RUN)!, { ...w.deps, provider: inFlight })).rejects.toBeInstanceOf(RecordChanged);
      w.clock.t += SETTLE.ms;
      expect(w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')!.id).toBeUndefined();
      return w;
    };

    it('stores the id an undo saw for a step whose answer was lost; with the label taken off, the next undo reads it by that id, names it with its cost and keeps the token; it finishes on a 404 with no acceptance', async () => {
      const w = await lostServer();
      const server = w.cloud.resources.find((r) => r.kind === 'server')!;
      const deps = w.undoDeps(NEW_TOKEN);
      const failing: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => { if (kind === 'server') throw new ProviderError('http-500'); return deps.provider.remove(kind, id); } } };
      const first = await w.undoing(failing, { deleteBucket: true });
      expect(first).toMatchObject({ token: 'not-revoked', unaccounted: ['server-1'] });
      expect(w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')).toMatchObject({ seenId: server.id });
      (server as { labels: Record<string, string> }).labels = {};
      const second = await w.undoing(deps, { deleteBucket: true });
      expect(second).toMatchObject({ token: 'not-revoked', unaccounted: ['server-1'], remaining: expect.arrayContaining([expect.objectContaining({ id: server.id })]) });
      expect(second.left).toContainEqual(expect.objectContaining({ id: server.id, reason: expect.stringContaining('a read by its id shows the server the run made') }));
      expect(second.leftInWords).toMatch(new RegExp(`server ${server.name} \\(2xCPU-4GB\\).* EUR a month`));
      // A person removes it at the provider: its disk is left detached.
      w.cloud.resources.splice(w.cloud.resources.indexOf(server), 1);
      for (const d of w.cloud.resources) if (d.kind === 'disk' && d.parent === server.id) delete (d as { parent?: string }).parent;
      expect(await w.undoing(deps, { deleteBucket: true })).toMatchObject({ accounted: ['server-1'], unaccounted: [], failed: [], remaining: [], token: 'revoked' });
    });

    it('stores no id when two resources match the step, and leaves it to the person', async () => {
      const w = await lostServer();
      const server = w.cloud.resources.find((r) => r.kind === 'server')!;
      w.cloud.plant({ ...server, id: 'a-second-copy' });
      const deps = w.undoDeps(NEW_TOKEN);
      const failing: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => { if (kind === 'server') throw new ProviderError('http-500'); return deps.provider.remove(kind, id); } } };
      await w.undoing(failing, { deleteBucket: true });
      expect(w.store.get(RUN)!.steps.find((s) => s.key === 'server-1')!.seenId).toBeUndefined();
      for (const r of w.cloud.resources.filter((x) => x.kind === 'server')) (r as { labels: Record<string, string> }).labels = {};
      await expect(w.undoing(deps, { deleteBucket: true })).rejects.toThrow(/steps server-1 may have made something no list shows/);
    });

    // Missing from every list, but a direct read still shows it: named, remaining, and the token stays.
    for (const kind of ['server', 'network', 'storage', 'user', 'disk'] as const) {
      it(`${kind}: missing from the lists but still readable keeps the token`, async () => {
        const w = await finished();
        const target = w.cloud.resources.find((r) => r.kind === kind && (kind !== 'user' || r.name === resourceName(RUN, 'user-nodes')))!;
        const deps = w.undoDeps(NEW_TOKEN);
        const hidden: typeof deps = { ...deps, provider: { ...deps.provider,
          labelled: async (k, runId) => (await deps.provider.labelled(k, runId)).filter((r) => r.id !== target.id),
          children: async (k, parent) => (await deps.provider.children(k, parent)).filter((r) => r.id !== target.id),
          // A delete of it answers and does nothing.
          remove: async (k, id) => (id === target.id ? undefined : deps.provider.remove(k, id)),
        } };
        // A user's storage is kept: removing it would take the user with it, which a 404 on the storage then proves.
        const out = await w.undoing(hidden, { deleteBucket: kind !== 'user' });
        expect(w.cloud.resources.some((r) => r.id === target.id)).toBe(true);
        expect(out.token).toBe('not-revoked');
        expect(out.remaining.map((r) => r.id)).toContain(target.id);
      });
    }
  });

  it('a server of the run whose label was taken off is read by its id, named with its cost, keeps the token, and the undo finishes once the label is back', async () => {
    const w = await finished();
    const server = w.cloud.resources.find((r) => r.kind === 'server' && r.name === resourceName(RUN, 'server-1'))!;
    (server as { labels: Record<string, string> }).labels = {};
    delete (server as { parent?: string }).parent; // off the run's network too, so nothing else refuses
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(w.cloud.resources.some((r) => r.id === server.id)).toBe(true);
    expect(out).toMatchObject({ token: 'not-revoked', remaining: expect.arrayContaining([expect.objectContaining({ id: server.id })]) });
    expect(out.left).toContainEqual(expect.objectContaining({ id: server.id, reason: expect.stringContaining('remove it at the provider, or put the run\'s label back and undo again') }));
    expect(out.leftInWords).toMatch(new RegExp(`server ${server.name} \\(2xCPU-4GB\\).* EUR a month`));
    (server as { labels: Record<string, string> }).labels = { [RUN_LABEL]: RUN };
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(w.cloud.resources).toEqual([]);
  });

  for (const kind of ['server', 'network', 'storage'] as const) {
    it(`reads a recorded ${kind} no list shows by its id: present is named and remaining, gone (404) is gone, unreadable is a failure`, async () => {
      const w = await finished();
      const step = kind === 'server' ? 'server-1' : kind;
      const id = w.store.get(RUN)!.steps.find((s) => s.key === step)!.id!;
      const deps = w.undoDeps(NEW_TOKEN);
      // No list shows it: as if its label were gone.
      const hidden = (read: (id: string) => Promise<Resource | undefined>): typeof deps => ({ ...deps, provider: { ...deps.provider,
        labelled: async (k, runId) => (await deps.provider.labelled(k, runId)).filter((r) => r.id !== id),
        readById: async (k, i) => (i === id ? read(i) : deps.provider.readById(k, i)),
      } });
      const present = await w.undoing(hidden((i) => deps.provider.readById(kind, i)), { deleteBucket: true });
      expect(present.remaining.map((r) => r.id)).toContain(id);
      expect(present.token).toBe('not-revoked');
      const unreadable = await w.undoing(hidden(async () => { throw new ProviderError('http-503'); }), { deleteBucket: true });
      expect(unreadable.failed).toContainEqual(expect.objectContaining({ kind, id, error: expect.stringContaining('a direct read of it did not answer') }));
      expect(unreadable.token).toBe('not-revoked');
      if (kind === 'storage') {
        // A storage the person keeps (no deleteBucket) is kept and named, not remaining.
        const keptOne = await w.undoing(hidden((i) => deps.provider.readById(kind, i)));
        expect(keptOne.kept.map((r) => r.id)).toContain(id);
        expect(keptOne.remaining.map((r) => r.id)).not.toContain(id);
      }
      const gone = await w.undoing(hidden(async () => undefined), { deleteBucket: true });
      expect(gone.remaining.map((r) => r.id)).not.toContain(id);
      expect(gone.failed.filter((f) => f.id === id)).toEqual([]);
    });
  }

  describe('one rule for gone, for every kind', () => {
    const KINDS = ['server', 'network', 'storage', 'user', 'bucket', 'disk'] as const;
    type Kind = (typeof KINDS)[number];
    const prepare = (w: World, kind: Kind) => {
      // A bucket is removed on its own only when its storage holds something not the run's.
      if (kind === 'bucket') w.cloud.plant({ kind: 'user', id: 'person', name: 'a-person', labels: {}, parent: w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id! });
    };
    const runs = (r: Resource) => r.labels[RUN_LABEL] === RUN || r.name.startsWith(resourceName(RUN, ''));
    /** The provider gets round to the deletes it answered: everything of that kind of the run's goes. */
    const lands = (w: World, kind: Kind) => {
      const gone = new Set(w.cloud.resources.filter((r) => r.kind === kind && runs(r)).map((r) => r.id));
      for (let grew = true; grew; ) {
        grew = false;
        for (const r of w.cloud.resources) if (r.parent && gone.has(r.parent) && !gone.has(r.id) && r.kind !== 'disk') (gone.add(r.id), (grew = true));
      }
      for (const r of w.cloud.resources) if (r.kind === 'disk' && r.parent && gone.has(r.parent)) delete (r as { parent?: string }).parent;
      for (let i = w.cloud.resources.length - 1; i >= 0; i--) if (gone.has(w.cloud.resources[i]!.id)) w.cloud.resources.splice(i, 1);
    };
    const silentOn = (deps: UndoDeps, kind: Kind): UndoDeps => ({ ...deps, provider: { ...deps.provider, remove: async (k, id) => (k === kind ? undefined : deps.provider.remove(k, id)) } });
    const failingReads = (deps: UndoDeps, kind: Kind): UndoDeps => ({ ...deps, provider: { ...deps.provider,
      labelled: async (k, runId) => { if (k === kind) throw new ProviderError('http-503'); return deps.provider.labelled(k, runId); },
      children: async (k, parent) => { if (k === kind) throw new ProviderError('http-503'); return deps.provider.children(k, parent); },
    } });

    for (const kind of KINDS) {
      it(`${kind}: a slow delete keeps the token and the next undo finishes once it lands; one that never lands stays open; a failed read stays open`, async () => {
        for (const ending of ['lands', 'never', 'unread'] as const) {
          const w = await finished();
          prepare(w, kind);
          const deps = w.undoDeps(NEW_TOKEN);
          // A user's storage is kept: removing the storage would take the user with it, whatever its own delete did.
          const deleteBucket = kind !== 'user';
          const first = await w.undoing(ending === 'unread' ? failingReads(deps, kind) : silentOn(deps, kind), { deleteBucket });
          expect(first.token, `${kind} ${ending}: the first undo`).toBe('not-revoked');
          if (ending === 'lands') lands(w, kind);
          const second = await w.undoing(ending === 'never' ? silentOn(deps, kind) : deps, { deleteBucket });
          // A bucket has no read of its own: with its storage staying, its going is never proved, so the person accepts it.
          expect(second.token, `${kind} ${ending}: the second undo`).toBe(ending === 'never' || kind === 'bucket' ? 'not-revoked' : 'revoked');
          if (kind === 'bucket' && ending !== 'never') expect(second.unaccounted).toEqual(['bucket']);
        }
      });
    }
  });

  it('keeps the token when a bucket delete answers but a read still shows the bucket', async () => {
    const w = await finished();
    const storage = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
    w.cloud.plant({ kind: 'user', id: 'person', name: 'a-person', labels: {}, parent: storage });
    const deps = w.undoDeps(NEW_TOKEN);
    const silent: typeof deps = { ...deps, provider: { ...deps.provider, remove: async (kind, id) => (kind === 'bucket' ? undefined : deps.provider.remove(kind, id)) } };
    const out = await w.undoing(silent, { deleteBucket: true });
    expect(out).toMatchObject({ token: 'not-revoked', failed: [expect.objectContaining({ kind: 'bucket', error: expect.stringContaining('still shows it') })] });
  });

  describe('a bucket that holds data, with deleteBucket', () => {
    const bucketOf = (w: Awaited<ReturnType<typeof finished>>) => w.cloud.resources.find((r) => r.kind === 'bucket' && r.name === resourceName(RUN, 'bucket'))!.id;

    it('is kept with its storage, each named with why and the storage\'s cost a month; the users go first, nothing is forced, and the token is revoked as usual', async () => {
      const w = await finished();
      w.cloud.objects.set(bucketOf(w), 3);
      const order: string[] = [];
      const deps = w.undoDeps(NEW_TOKEN);
      const watched: UndoDeps = { ...deps, provider: { ...deps.provider,
        remove: async (kind, id) => (order.push(`remove:${kind}`), deps.provider.remove(kind, id)),
        objectCount: async (id) => (order.push('count'), deps.provider.objectCount(id)),
      } };
      const out = await w.undoing(watched, { deleteBucket: true });
      expect(out).toMatchObject({ failed: [], remaining: [], unaccounted: [], token: 'revoked' });
      expect(order.indexOf('count')).toBeGreaterThan(order.lastIndexOf('remove:user'));
      expect(order).not.toContain('remove:bucket');
      expect(order).not.toContain('remove:storage');
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1, user: 0, 'access-key': 0 });
      expect(out.keptItems).toEqual([
        expect.objectContaining({ kind: 'bucket', name: resourceName(RUN, 'bucket'), reason: 'kept: it holds 3 objects', holdsData: { objects: 3 } }),
        expect.objectContaining({ kind: 'storage', name: resourceName(RUN, 'storage'), reason: `kept: its bucket ${resourceName(RUN, 'bucket')} holds data`, monthly: expect.stringMatching(/^\d+(\.\d+)?$/), currency: 'EUR' }),
      ]);
      expect(out.leftInWords).toContain(`storage ${resourceName(RUN, 'storage')} (kept: its bucket ${resourceName(RUN, 'bucket')} holds data)`);
    });

    it('is kept when its count reads none but its own listing does not: versioning turned on (suspended too), an unfinished upload, an object the count misses. It is listed once every user of the run is gone, by a deploy user made for it and removed right after, and the key\'s secret is in nothing kept or logged', async () => {
      const cases = [
        [{ versioning: 'enabled' }, 'kept: versioning on it reads enabled, so old versions or delete markers may be in it that a listing does not show'],
        [{ versioning: 'suspended' }, 'kept: versioning on it reads suspended, so old versions or delete markers may be in it that a listing does not show'],
        [{ uploads: true }, 'kept: an upload to it is unfinished, and its parts stay stored until the upload is aborted'],
        [{ objects: true }, 'kept: its listing shows an object its count did not'],
      ] as const;
      for (const [listing, reason] of cases) {
        const w = await finished();
        w.cloud.listing.set(resourceName(RUN, 'bucket'), listing);
        const order: string[] = [];
        const deps = w.undoDeps(NEW_TOKEN);
        const watched: UndoDeps = { ...deps, provider: { ...deps.provider,
          remove: async (kind, id) => (order.push(`remove:${kind}`), deps.provider.remove(kind, id)),
          bucketHolds: async (storage, bucket, key) => (order.push('list'), deps.provider.bucketHolds(storage, bucket, key)),
        } };
        const out = await w.undoing(watched, { deleteBucket: true });
        expect(out.keptItems.find((k) => k.kind === 'bucket'), reason).toMatchObject({ reason, holdsData: { objects: 'unknown' } });
        expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
        expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1, user: 0, 'access-key': 0 });
        // The run's two users go before the listing; the one made to list goes right after it.
        expect(order.filter((o) => o === 'remove:user' || o === 'list')).toEqual(['remove:user', 'remove:user', 'list', 'remove:user']);
        expect(order).not.toContain('remove:bucket');
        const secrets = [...w.cloud.secrets.values()];
        for (const said of [JSON.stringify(out), JSON.stringify(w.logs), JSON.stringify(w.store.get(RUN))]) for (const secret of secrets) expect(said).not.toContain(secret);
      }
    });

    it('removes the listing user an earlier undo left behind (it died between making and removing it): the user is the run\'s by its name', async () => {
      const w = await finished();
      const storage = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
      w.cloud.plant({ kind: 'user', id: 'left-inspect', name: resourceName(RUN, 'user-inspect'), labels: {}, parent: storage });
      const out = await w.undoing(w.undoDeps(NEW_TOKEN));
      expect(out.removed.map((r) => r.id)).toContain('left-inspect');
      expect(out.left.filter((l) => l.kind === 'user')).toEqual([]);
      expect(counts(w.cloud)).toMatchObject({ user: 0 });
    });

    it('is not removed when its listing is refused, or when the user made to list it does not go: either keeps the token, and no user of the run stays standing unnamed', async () => {
      for (const fault of ['refused', 'stays'] as const) {
        const w = await finished();
        const deps = w.undoDeps(NEW_TOKEN);
        if (fault === 'refused') w.cloud.failAlways.add(`list:bucket-${resourceName(RUN, 'bucket')}`);
        let users = 0;
        const run: UndoDeps = fault === 'refused' ? deps : { ...deps, provider: { ...deps.provider,
          remove: async (kind, id) => (kind === 'user' && ++users === 3 ? undefined : deps.provider.remove(kind, id)),
        } };
        const out = await w.undoing(run, { deleteBucket: true });
        expect(counts(w.cloud), fault).toMatchObject({ storage: 1, bucket: 1, user: fault === 'refused' ? 0 : 1 });
        expect(out.left.find((l) => l.kind === 'bucket')?.reason, fault).toMatch(fault === 'refused' ? /^its listing could not be read \(.+\), so it was not removed$/ : /^the user that listed it still stands, so it was not removed$/);
        expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: fault === 'refused' ? 'bucket' : 'user' })]) });
      }
    });

    it('is kept when the provider gives no count: a count not known is never read as empty', async () => {
      const w = await finished();
      w.cloud.countUnknown.add(bucketOf(w));
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(out.keptItems.find((k) => k.kind === 'bucket')).toMatchObject({ holdsData: { objects: 'unknown' }, reason: 'kept: the provider does not say how many objects it holds' });
      expect(out).toMatchObject({ failed: [], token: 'revoked' });
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1 });
    });

    it('is kept when something is written between the count and the removal: the provider\'s refusal is the last word, and the token is still revoked', async () => {
      const w = await finished();
      w.cloud.writeAfterCount.add(bucketOf(w));
      const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(out.keptItems.find((k) => k.kind === 'bucket')).toMatchObject({ reason: expect.stringMatching(/written to it after it was counted/) });
      expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1 });
    });

    it('is not counted or removed while a user of the run cannot be removed, and that failure keeps the token', async () => {
      const w = await finished();
      w.cloud.failAlways.add(`remove:${w.cloud.resources.find((r) => r.kind === 'user' && r.name === resourceName(RUN, 'user-nodes'))!.id}`);
      const deps = w.undoDeps(NEW_TOKEN);
      let counted = 0;
      const out = await w.undoing({ ...deps, provider: { ...deps.provider, objectCount: async (id) => (counted++, deps.provider.objectCount(id)) } }, { deleteBucket: true });
      expect(counted).toBe(0);
      expect(out.left.map((l) => l.reason)).toContain('a user of the run could not be removed, so the bucket was not counted or removed');
      expect(out).toMatchObject({ token: 'not-revoked', failed: expect.arrayContaining([expect.objectContaining({ kind: 'user' })]) });
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1 });
    });
  });

  describe('a later pass over what an undo kept', () => {
    const bucketOf = (w: Awaited<ReturnType<typeof finished>>) => w.cloud.resources.find((r) => r.kind === 'bucket' && r.name === resourceName(RUN, 'bucket'))!.id;
    const pass = (w: Awaited<ReturnType<typeof finished>>, items: Parameters<typeof removeKept>[1], token = 'cloud-token-third-5e2a', serves = false) =>
      removeKept(w.store.get(RUN)!, items, w.undoDeps(token, serves), { tokenExpiresAt: new Date(w.clock.t + 3600_000).toISOString() });

    it('removes the bucket and the storage once the person has emptied the bucket, proves the storage gone by a read, and revokes its token', async () => {
      const w = await finished();
      w.cloud.objects.set(bucketOf(w), 2);
      const first = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      expect(first.keptItems.map((k) => k.kind)).toEqual(['bucket', 'storage']);
      w.cloud.objects.set(bucketOf(w), 0); // emptied by hand
      const out = await pass(w, first.keptItems);
      expect(out).toMatchObject({ failed: [], left: [], keptItems: [], token: 'revoked', leftInWords: 'Nothing billed is left.' });
      expect(out.removed.map((r) => r.kind)).toEqual(['bucket', 'storage']);
      expect(counts(w.cloud)).toMatchObject({ storage: 0, bucket: 0 });
    });

    it('keeps again what still holds data, named with why, and still revokes the token: kept is no failure', async () => {
      const w = await finished();
      w.cloud.objects.set(bucketOf(w), 2);
      const first = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
      w.cloud.objects.set(bucketOf(w), 5);
      const out = await pass(w, first.keptItems);
      expect(out).toMatchObject({ failed: [], removed: [], token: 'revoked' });
      expect(out.keptItems.map((k) => k.reason)).toEqual(['kept: it holds 5 objects', `kept: its bucket ${resourceName(RUN, 'bucket')} holds data`]);
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1 });
    });

    it('removes a bucket the undo kept by choice, once it holds nothing', async () => {
      const w = await finished();
      const first = await w.undoing(w.undoDeps(NEW_TOKEN));
      expect(first.keptItems.map((k) => k.reason)).toEqual(['kept, as the undo was asked to keep the bucket', 'kept, as the undo was asked to keep the bucket']);
      const out = await pass(w, first.keptItems);
      expect(out).toMatchObject({ failed: [], keptItems: [], token: 'revoked' });
      expect(counts(w.cloud)).toMatchObject({ storage: 0, bucket: 0 });
    });

    it('leaves a kept storage that no longer carries the run\'s label and name, touching nothing in it', async () => {
      const w = await finished();
      const first = await w.undoing(w.undoDeps(NEW_TOKEN));
      const storage = w.cloud.resources.find((r) => r.kind === 'storage')!;
      (storage as { name: string }).name = 'renamed-by-a-person';
      const out = await pass(w, first.keptItems);
      expect(out.left).toEqual([expect.objectContaining({ id: storage.id, reason: expect.stringMatching(/no longer carries the run's label/) })]);
      expect(out.removed).toEqual([]);
      expect(w.cloud.resources.filter((r) => r.kind === 'bucket')).toHaveLength(1);
    });

    it('is refused while the region serves apps, with an expired token, and when the undo kept no storage', async () => {
      const w = await finished();
      const first = await w.undoing(w.undoDeps(NEW_TOKEN));
      await expect(pass(w, first.keptItems, undefined, true)).rejects.toThrow(/serves apps/);
      await expect(removeKept(w.store.get(RUN)!, first.keptItems, w.undoDeps('cloud-token-third-5e2a'), { tokenExpiresAt: new Date(w.clock.t - 1).toISOString() })).rejects.toThrow(/expired/);
      await expect(pass(w, [])).rejects.toThrow(/kept nothing/);
      expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1 });
    });
  });

  it('reads the storage\'s users and buckets again just before removing it: a bucket made since the first read keeps it, named, and the storage is never asked to go', async () => {
    const w = await finished();
    const storage = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
    const deps = w.undoDeps(NEW_TOKEN);
    const removes: string[] = [];
    const provider = {
      ...deps.provider,
      remove: async (kind: ResourceKind, id: string) => {
        removes.push(kind);
        await deps.provider.remove(kind, id);
        if (kind === 'bucket') w.cloud.plant({ kind: 'bucket', id: 'late', name: 'late-bucket', labels: {}, parent: storage });
      },
    };
    const out = await w.undoing({ ...deps, provider }, { deleteBucket: true });
    expect(removes).toContain('bucket');
    expect(removes).not.toContain('storage');
    expect(out.left).toContainEqual(expect.objectContaining({ kind: 'storage', id: storage, reason: expect.stringContaining('bucket late-bucket, made since the undo first read it') }));
    expect(out.token).toBe('not-revoked');
  });

  it('keeps the run\'s network while a server that is not the run\'s is attached to it, naming that server, and removes it once it is gone', async () => {
    const w = await finished();
    const network = w.store.get(RUN)!.steps.find((s) => s.key === 'network')!.id!;
    w.cloud.plant({ kind: 'server', id: 'their-db', name: 'their-db', labels: {}, parent: network });
    const first = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(first.left).toContainEqual({ kind: 'network', id: network, name: resourceName(RUN, 'network'), reason: expect.stringContaining('server their-db is attached to it and is not the run\'s') });
    expect(first.failed).toEqual([]);
    expect(first.remaining.map((r) => r.id)).toEqual([network]);
    expect(first.token).toBe('not-revoked');
    expect(w.cloud.resources.map((r) => r.id)).toEqual(expect.arrayContaining(['their-db', network]));
    w.cloud.resources.splice(w.cloud.resources.findIndex((r) => r.id === 'their-db'), 1);
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });

  it('goes on past a removal that fails, records it, and keeps the token while something remains', async () => {
    const w = await finished();
    const idOf = (key: string) => w.store.get(RUN)!.steps.find((s) => s.key === key)!.id!;
    const server = idOf('server-1');
    w.cloud.failOnce.add(`remove:${server}`);
    const first = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    // The network is not asked to go while a read shows the run's server still on it.
    expect(first.failed).toEqual([{ kind: 'server', id: server, error: 'the provider answered http-500' }]);
    expect(first.removed.map((r) => r.kind)).toEqual(['server', 'disk', 'user', 'user', 'bucket', 'storage']);
    expect(first.remaining.map((r) => r.id)).toEqual([server, expect.stringMatching(/^disk-/), idOf('network')]);
    expect(first.token).toBe('not-revoked');
    expect(w.logs).toContainEqual(expect.objectContaining({ operation: 'regionUndo', kind: 'server', id: server }));
    // The next undo removes them both.
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });

  it('a token of another account that sees none of the run\'s items stops the run, its undo and its kept pass before anything is listed, counted, removed or revoked; a colleague\'s token that sees them goes on, and so does an old record', async () => {
    const w = world();
    w.begin();
    const mid = await drive(w, stepDone('network'));
    expect(mid.account).toBe('account-1');
    // Another account altogether: the step is refused, nothing is made.
    w.cloud.accountOf.set(TOKEN, 'account-2');
    w.cloud.blind.add(TOKEN);
    const refusedRun = await drive(w);
    expect(refusedRun.steps.find((s) => s.status !== 'done')).toMatchObject({ status: 'refused', error: RUN_TOKEN_SEES_NONE });
    expect(w.cloud.count('server', RUN)).toBe(0);
    w.stop();
    w.cloud.accountOf.set(NEW_TOKEN, 'account-2');
    w.cloud.blind.add(NEW_TOKEN);
    const total = w.cloud.resources.length;
    const asked: string[] = [];
    const other = { ...w.undoDeps(NEW_TOKEN), serves: async (id: string) => (asked.push(id), false) };
    await expect(w.undoing(other, { deleteBucket: true })).rejects.toThrow(ACCOUNT_SEES_NONE);
    await expect(removeKept(w.store.get(RUN)!, [{ kind: 'storage', id: 'x', name: 'x', reason: 'r' } as never], other, { tokenExpiresAt: new Date(w.clock.t + 3600_000).toISOString() })).rejects.toThrow(ACCOUNT_SEES_NONE);
    expect(asked).toEqual([]); // refused before the region is even asked about
    expect(w.cloud.resources).toHaveLength(total);
    expect(w.cloud.revoked.has(NEW_TOKEN)).toBe(false);
    // A colleague's sub-user of the same account: another name, the same items. The undo goes on and says so.
    w.cloud.blind.delete(NEW_TOKEN);
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ account: 'items-seen', remaining: [] });
  });

  it('a run stored before it kept an account: its undo goes on when the token sees one of its items, and stops when it sees none', async () => {
    const w = await finished();
    const { account: _a, ...old } = w.store.get(RUN)!;
    w.store.set(RUN, old);
    w.cloud.blind.add(NEW_TOKEN);
    await expect(w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).rejects.toThrow(ACCOUNT_SEES_NONE);
    w.cloud.blind.delete(NEW_TOKEN);
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ account: 'items-seen', remaining: [] });
  });

  it('a run that kept no account and recorded no item: its undo goes on only when no create ever began, so its token can be revoked; a create begun stops it, since what it made has no id', async () => {
    for (const begun of [false, true]) {
      const w = world();
      w.begin();
      if (begun) {
        const r = w.store.get(RUN)!;
        w.store.set(RUN, { ...r, steps: r.steps.map((s) => (s.key === 'storage' ? { ...s, status: 'uncertain' as const, since: new Date(w.clock.t).toISOString() } : s)) });
      }
      w.stop();
      w.clock.t += SETTLE.ms;
      w.cloud.blind.add(NEW_TOKEN);
      w.cloud.accountOf.set(NEW_TOKEN, 'account-2');
      expect(w.store.get(RUN)!.account, String(begun)).toBeUndefined();
      if (begun) await expect(w.undoing(w.undoDeps(NEW_TOKEN), { acceptUnaccounted: true })).rejects.toThrow(ACCOUNT_SEES_NONE);
      else expect(await w.undoing(w.undoDeps(NEW_TOKEN))).toMatchObject({ account: 'nothing-made', failed: [], token: 'revoked' });
    }
    expect(ACCOUNT_SEES_NONE).toMatch(/revoke the run's token at the provider$/);
  });

  it('cannot use a token the run already revoked: the undo stops at its first read, and a new token works', async () => {
    const w = await finished();
    await expect(w.provider.labelled('server', RUN)).rejects.toEqual(new ProviderError('unauthorized'));
    const total = w.cloud.resources.length;
    await expect(w.undoing(w.undoDeps(TOKEN))).rejects.toThrow(ACCOUNT_SEES_NONE);
    expect(w.cloud.resources).toHaveLength(total);
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });
});

it('keeps the token out of every log line, record, plan and answer, also when the provider repeats it in its text, a label key, another case or base64', async () => {
  const w = world({ echoToken: true });
  for (const s of stepsOf(form)) w.cloud.failOnce.add(`create:${resourceName(RUN, s.key)}`);
  w.cloud.loseAnswer.add(resourceName(RUN, 'server-2'));
  w.cloud.failOnce.add('prices');
  w.begin();
    const record = await drive(w);
  expect(runState(record)).toBe('done');
  const basic = btoa(`someone:${TOKEN}`);
  const echoing = guardedProvider({ ...w.cloud.as(NEW_TOKEN), labelled: async () => ({ items: [{ kind: 'server', id: 's', name: basic, labels: { [TOKEN.toUpperCase()]: btoa(TOKEN) } }], complete: true }) }, TOKEN);
  const answered = await echoing.labelled('server', RUN);
  const thrown: string[] = [];
  await w.provider.remove('server', 'no-such-server').catch((e: unknown) => thrown.push(e instanceof Error ? `${e.message} ${e.stack ?? ''}` : String(e)));
  const seen = JSON.stringify({ logs: w.logs, record, stored: w.store.get(RUN), plan: plan(form, await w.cloud.as(NEW_TOKEN).prices('zone-1')), answered, listed: await guardedProvider(w.cloud.as(NEW_TOKEN), NEW_TOKEN).labelled('server', RUN), thrown });
  expect(thrown).toHaveLength(1);
  expect(seen).toContain('[redacted]');
  for (const repeated of [TOKEN, TOKEN.toUpperCase(), NEW_TOKEN, NEW_TOKEN.toUpperCase(), btoa(TOKEN), basic]) expect(seen).not.toContain(repeated);
});
