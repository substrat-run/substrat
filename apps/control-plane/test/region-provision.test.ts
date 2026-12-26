import { describe, expect, it } from 'vitest';
import { plan, provisionForm, REGION_NODES_DEFAULT, REGION_SERVER_PLAN_DEFAULT, resourceName, stepsOf, stillCosting } from '../src/region-provision/plan.js';
import { guardedProvider, RUN_LABEL, type CloudProvider, type ResourceKind } from '../src/region-provision/provider.js';
import { advance, attempt, runState, startRun, undo, UndoRefused, UNCERTAIN_CAP, type RunDeps, type RunRecord, type StepRecord } from '../src/region-provision/run.js';
import { FakeCloud, FakeVault, PRICES, DEPLOY_PUBLIC_KEY } from './region-provision-fake.js';

const TOKEN = 'cloud-token-1d4b7f0e9a';
const RUN = '01JZRUN000000000000000000A';
const NEIGHBOUR = '01JZRUN000000000000000000AB'; // the same prefix: only the exact label may match
const form = provisionForm.parse({ regionId: 'eu-test', zone: 'zone-1', baseDomain: 'eu-test.example.test', ceilingMonthly: '60', deployPublicKey: DEPLOY_PUBLIC_KEY });
const KINDS: ResourceKind[] = ['storage', 'bucket', 'user', 'access-key', 'network', 'server', 'firewall'];
const EXPECTED: Record<ResourceKind, number> = { storage: 1, bucket: 1, user: 2, 'access-key': 2, network: 1, server: 2, firewall: 2 };

/** A run's world: the fake account behind the guard, a vault, a clock the test moves, and every log line. */
function world(options: { echoToken?: boolean; failRegister?: boolean } = {}) {
  const cloud = new FakeCloud({ prices: PRICES, token: TOKEN, echoToken: options.echoToken });
  const provider = guardedProvider(cloud, TOKEN);
  const vault = new FakeVault();
  const clock = { t: Date.parse('2026-12-26T10:00:00Z') };
  const logs: Record<string, unknown>[] = [];
  const registered: unknown[] = [];
  let failRegister = options.failRegister ?? false;
  const deps: RunDeps = {
    provider,
    vault,
    now: () => new Date(clock.t),
    log: (line) => logs.push(line),
    settle: { ms: 60_000, lists: 3 },
    register: async (input) => {
      if (failRegister) {
        failRegister = false;
        throw new Error('registry unavailable');
      }
      registered.push(input);
    },
  };
  return { cloud, provider, vault, clock, logs, registered, deps };
}

/** Advance until the run is no longer running, 30 s of clock per attempt. */
async function drive(record: RunRecord, w: ReturnType<typeof world>): Promise<RunRecord> {
  for (let i = 0; i < 300; i++) {
    if (runState(record) !== 'running') return record;
    record = await advance(record, w.deps);
    w.clock.t += 30_000;
  }
  throw new Error('the run did not finish');
}

const counts = (cloud: FakeCloud, runId = RUN) => Object.fromEntries(KINDS.map((k) => [k, cloud.count(k, runId)]));

describe('the plan', () => {
  it('prices every server, disk, public address and the storage minimum, hourly and monthly, with tax as the list states it', () => {
    const p = plan(form, PRICES);
    expect(p).toMatchObject({ ok: true, currency: 'EUR', taxIncluded: false, hourly: '0.08544', monthly: '57.416', totalMonthly: '57.416' });
    if ('items' in p) throw new Error('unexpected refusal');
    expect(p.lines.map((l) => `${l.step} ${l.item}`)).toEqual([
      'storage object-storage', 'network private-network',
      'server-1 server:2xCPU-4GB', 'server-1 disk-gb', 'server-1 ipv4',
      'server-2 server:2xCPU-4GB', 'server-2 disk-gb', 'server-2 ipv4',
    ]);
    expect(p.lines[0]).toEqual({ step: 'storage', item: 'object-storage', quantity: 1, hourly: '0.00744', monthly: '5' });
  });

  it('refuses an item the price list does not price, rather than counting it free', () => {
    const { ipv4: _ipv4, ...items } = PRICES.items;
    expect(plan(form, { ...PRICES, items })).toEqual({ ok: false, refused: 'unpriced', items: ['ipv4'] });
  });

  it('judges the ceiling on the total including what an earlier stopped run of the region still costs', async () => {
    const cloud = new FakeCloud({ prices: PRICES, token: TOKEN });
    cloud.plant({ kind: 'server', id: 'left-1', name: resourceName(NEIGHBOUR, 'server-1'), labels: { [RUN_LABEL]: NEIGHBOUR }, billing: stepsOf(form)[8]!.billing });
    const earlier = await stillCosting(cloud, PRICES, [NEIGHBOUR]);
    expect(earlier).toEqual({ monthly: '26.208' });
    expect(plan(form, PRICES, '26.208')).toMatchObject({ ok: false, refused: 'over-ceiling', totalMonthly: '83.624', ceilingMonthly: '60' });

    // The run re-checks at its first step and creates nothing.
    const w = world();
    w.cloud.plant(cloud.resources[0]!);
    const record = await drive(startRun(RUN, form, [NEIGHBOUR]), w);
    expect(runState(record)).toBe('refused');
    expect(record.steps[0]).toMatchObject({ key: 'check', status: 'refused', error: expect.stringContaining('above the ceiling') });
    expect(w.cloud.resources).toHaveLength(1);
  });

  it('takes two nodes and the one named default size when the form gives none', () => {
    expect(form).toMatchObject({ nodes: REGION_NODES_DEFAULT, serverPlan: REGION_SERVER_PLAN_DEFAULT });
    expect(stepsOf(form).filter((s) => s.kind === 'server')).toHaveLength(2);
  });
});

describe('the run', () => {
  it('finishes with every step failing once, makes each resource once, and revokes the token last', async () => {
    const w = world({ failRegister: true });
    for (const s of stepsOf(form)) w.cloud.failOnce.add(`create:${resourceName(RUN, s.key)}`);
    w.cloud.failOnce.add('prices');
    w.cloud.failOnce.add('revoke');
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('done');
    expect(counts(w.cloud)).toEqual(EXPECTED);
    expect(w.cloud.duplicates).toEqual([]);
    expect(record.steps.every((s) => s.attempts >= 2)).toBe(true);
    expect(w.registered).toHaveLength(1);
    expect(record.steps.at(-1)).toMatchObject({ key: 'revoke', status: 'done', outcome: 'revoked' });
  });

  it('never makes a second one when a create succeeds with its answer lost and lists show it late', async () => {
    const w = world();
    w.cloud.listLag = 2;
    for (const s of stepsOf(form)) w.cloud.loseAnswer.add(resourceName(RUN, s.key));
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(counts(w.cloud)).toEqual(EXPECTED);
    // Label alone would have made a second one: the first retry ran before the list showed the first.
    expect(record.steps.find((s) => s.key === 'server-1')!.attempts).toBeGreaterThan(2);
  });

  it('makes nothing new when every step is attempted again after the run is done', async () => {
    const w = world();
    const record = await drive(startRun(RUN, form), w);
    for (const s of record.steps) {
      expect(await attempt(record, s.key, w.deps)).toMatchObject({ status: 'done', ...(s.id ? { id: s.id } : {}) });
    }
    expect(counts(w.cloud)).toEqual(EXPECTED);
    expect(w.cloud.duplicates).toEqual([]);
  });

  it('removes an access key whose secret was lost and makes a new one: never a key nobody holds', async () => {
    const w = world();
    const nodes = resourceName(RUN, 'key-nodes');
    const deploy = resourceName(RUN, 'key-deploy');
    w.vault.failPut.add(nodes); // made, then the secret was lost before it was held
    w.cloud.listLag = 2;
    w.cloud.loseAnswer.add(deploy); // made, its answer (and so its secret) lost, and listed late
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('done');
    const keys = w.cloud.resources.filter((r) => r.kind === 'access-key');
    expect(keys.map((k) => k.name).sort()).toEqual([deploy, nodes].sort());
    expect(w.cloud.duplicates).toEqual([]);
    for (const key of keys) expect(await w.vault.held(key.name)).toBe(key.id);
  });
});

describe('undo', () => {
  async function finished() {
    const w = world();
    const record = await drive(startRun(RUN, form), w);
    // A neighbour run in the same account, and an unlabelled resource bearing this run's own name.
    const neighbour = world();
    const theirs = await drive(startRun(NEIGHBOUR, form), { ...neighbour, deps: { ...neighbour.deps, provider: w.provider } });
    expect(runState(theirs)).toBe('done');
    w.cloud.plant({ kind: 'server', id: 'unlabelled-1', name: resourceName(RUN, 'server-1'), labels: {}, billing: [] });
    return { w, record };
  }

  it('removes only resources with exactly this run label, keeps the bucket unless confirmed, and revokes the token', async () => {
    const { w } = await finished();
    const before = counts(w.cloud, NEIGHBOUR);
    const out = await undo({ runId: RUN, regionId: form.regionId }, { provider: w.provider, serves: async () => false, log: () => {} });
    expect(out.kept.map((r) => r.kind).sort()).toEqual(['bucket', 'storage']);
    expect(counts(w.cloud)).toEqual({ ...Object.fromEntries(KINDS.map((k) => [k, 0])), bucket: 1, storage: 1 });
    expect(counts(w.cloud, NEIGHBOUR)).toEqual(before);
    expect(w.cloud.resources.some((r) => r.id === 'unlabelled-1')).toBe(true);
    expect(out.token).toBe('revoked');

    await undo({ runId: RUN, regionId: form.regionId }, { provider: w.provider, serves: async () => false, log: () => {} }, { deleteBucket: true });
    expect(KINDS.map((k) => w.cloud.count(k, RUN))).toEqual(KINDS.map(() => 0));
    expect(counts(w.cloud, NEIGHBOUR)).toEqual(before);
  });

  it('refuses a run whose region serves apps, and removes nothing', async () => {
    const { w } = await finished();
    const total = w.cloud.resources.length;
    await expect(undo({ runId: RUN, regionId: form.regionId }, { provider: w.provider, serves: async () => true, log: () => {} })).rejects.toBeInstanceOf(UndoRefused);
    expect(w.cloud.resources).toHaveLength(total);
  });
});

it('keeps the token out of every log line, error, plan and run record, also when the provider echoes it', async () => {
  const w = world({ echoToken: true });
  for (const s of stepsOf(form)) w.cloud.failOnce.add(`create:${resourceName(RUN, s.key)}`);
  w.cloud.loseAnswer.add(resourceName(RUN, 'key-nodes'));
  w.cloud.failOnce.add('prices');
  const record = await drive(startRun(RUN, form), w);
  expect(runState(record)).toBe('done');
  const thrown: string[] = [];
  const provider: CloudProvider = w.provider;
  for (const call of [() => provider.remove('server', 'no-such-server'), () => provider.prices('zone-1').then(() => provider.remove('bucket', 'none'))]) {
    await call().catch((e: unknown) => thrown.push(e instanceof Error ? `${e.message} ${e.stack ?? ''} ${String((e as { cause?: unknown }).cause ?? '')}` : String(e)));
  }
  expect(thrown).toHaveLength(2);
  const seen = JSON.stringify({ logs: w.logs, record, plan: plan(form, await provider.prices('zone-1')), listed: await provider.list('server'), thrown });
  expect(seen).toContain('[redacted]'); // the provider did echo it
  expect(seen).not.toContain(TOKEN);
  for (const { secret } of w.vault.keys.values()) expect(JSON.stringify({ logs: w.logs, record })).not.toContain(secret);
});

describe('a create that fails or is cut off', () => {
  it(`stops the run and asks a person after ${UNCERTAIN_CAP} failed creates of one step, making nothing more`, async () => {
    const w = world();
    w.cloud.failAlways.add(`create:${resourceName(RUN, 'network')}`);
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'network')).toMatchObject({ status: 'refused', failedCreates: UNCERTAIN_CAP, error: expect.stringMatching(/a person looks/) });
    expect(w.cloud.count('network', RUN) + w.cloud.count('server', RUN)).toBe(0);
  });

  it('is stored as uncertain before the create, so a run cut off mid-create waits and never makes a second one', async () => {
    const w = world();
    w.cloud.listLag = 2;
    const stored: StepRecord[] = [];
    w.deps.beforeCreate = async (step) => void stored.push(step);
    // Cut off in the network create: the create happened, and its answer never arrived.
    let record = startRun(RUN, form);
    for (;;) {
      const next = record.steps.find((s) => s.status !== 'done')!;
      if (next.key === 'network') break;
      record = await advance(record, w.deps);
    }
    stored.length = 0;
    w.cloud.loseAnswer.add(resourceName(RUN, 'network'));
    await advance(record, w.deps); // the answer is lost; only what was stored before the create survives
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ key: 'network', status: 'uncertain', failedCreates: 1 });
    record = { ...record, steps: record.steps.map((s) => (s.key === 'network' ? stored[0]! : s)) };
    record = await drive(record, w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.cloud.count('network', RUN)).toBe(1);
  });
});
