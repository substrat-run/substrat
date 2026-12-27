import { describe, expect, it } from 'vitest';
import {
  diskName, NODE_FIREWALL, plan, PRICES_NOT_IN_THE_API, provisionForm, REGION_NODES_DEFAULT, REGION_SERVER_PLAN_DEFAULT, resourceName, stepsOf, stillCosting, type PlannedStep,
} from '../src/region-provision/plan.js';
import { CREATE_TIMEOUT_MS, guardedProvider, ProviderError, RUN_LABEL, type CloudProvider, type ProviderClient, type ResourceKind } from '../src/region-provision/provider.js';
import {
  advance, attempt, RecordChanged, REVOKE_ATTEMPTS, runState, stepOpen, startRun, stopRun, undo, UndoRefused, UNCERTAIN_CAP, UNCERTAIN_SETTLE,
  type RunDeps, type RunRecord, type StepRecord, type UndoDeps, type UndoOptions,
} from '../src/region-provision/run.js';
import { DEPLOY_PUBLIC_KEY, FakeCloud, FakeVault, PRICES } from './region-provision-fake.js';

const TOKEN = 'cloud-token-1d4b7f0e9a';
const NEW_TOKEN = 'cloud-token-5e8c2a71f0';
const RUN = '01JZRUN000000000000000000A';
const OTHER = '01JZRUN000000000000000000B';
const NEIGHBOUR = '01JZRUN000000000000000000AB'; // the same prefix: only the exact label may match
const form = provisionForm.parse({ regionId: 'eu-test', zone: 'zone-1', baseDomain: 'eu-test.example.test', ceilingMonthly: '60', deployPublicKey: DEPLOY_PUBLIC_KEY });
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
/** The steps that create something at the provider; the others (check, firewall, register, revoke) make nothing. */
const creating = stepsOf(form).filter((s) => ['storage', 'bucket', 'user', 'access-key', 'network', 'server'].includes(s.kind));
/** What the fake names a step's create by: its resource name, or `key@` and its user's name for an access key. */
const createTarget = (s: PlannedStep) => (s.kind === 'access-key' ? `key@${resourceName(RUN, s.parentKey!)}` : resourceName(RUN, s.key));
const stepDone = (key: string) => (r: RunRecord) => r.steps.find((s) => s.key === key)?.status === 'done';
const counts = (cloud: FakeCloud, runId = RUN) => Object.fromEntries(KINDS.map((k) => [k, cloud.count(k, runId)]));

describe('the plan', () => {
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
      w.store.set(RUN, { ...started, steps: started.steps.map(damaged) });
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

  it('asks about the run\'s own region, never one the caller names (finding 4)', async () => {
    const w = await finished();
    const asked: string[] = [];
    const total = w.cloud.resources.length;
    await expect(w.undoing({ ...w.undoDeps(), serves: async (id) => (asked.push(id), true) })).rejects.toBeInstanceOf(UndoRefused);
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
    expect(out.left).toEqual([expect.objectContaining({ id: 'someone-elses-db', reason: expect.stringMatching(/not a name the run gave/) })]);
    expect(out.kept.map((r) => r.kind)).toEqual(['storage', 'bucket']);
    expect(counts(w.cloud)).toMatchObject({ storage: 1, bucket: 1, user: 0, 'access-key': 0, network: 0, disk: 0 });
    expect(w.cloud.resources.map((r) => r.id)).toEqual(expect.arrayContaining(['neighbour', 'stranger', 'someone-elses-db']));
  });

  it('leaves a server with a disk that is not the run\'s attached, and removes the run\'s own detached disk by its label (C)', async () => {
    const w = await finished();
    const [server1, server2] = ['server-1', 'server-2'].map((k) => w.store.get(RUN)!.steps.find((s) => s.key === k)!.id!);
    w.cloud.plant({ kind: 'disk', id: 'their-disk', name: 'their-data', labels: {}, parent: server1 });
    // server-2 was removed by hand earlier; its disk stayed, detached, under the run's label.
    await w.cloud.as('a-person-token').stopServer(server2!);
    await w.cloud.as('a-person-token').remove('server', server2!);
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.left.map((l) => l.id).sort()).toEqual([server1, 'their-disk'].sort());
    expect(out.removed.filter((r) => r.kind === 'disk').map((r) => r.name)).toEqual([diskName(resourceName(RUN, 'server-2'))]);
    expect(out.failed).toEqual([{ kind: 'network', id: expect.any(String), error: 'the provider answered http-409' }]);
    expect(out).toMatchObject({ token: 'not-revoked' });
    expect(w.cloud.resources.map((r) => r.id)).toEqual(expect.arrayContaining([server1, 'their-disk']));
  });

  it('removes only the users the run made: a person\'s user or bucket in the run\'s storage is left, and so is the storage (C)', async () => {
    const w = await finished();
    const storage = w.store.get(RUN)!.steps.find((s) => s.key === 'storage')!.id!;
    w.cloud.plant({ kind: 'user', id: 'person', name: 'a-person', labels: {}, parent: storage });
    w.cloud.plant({ kind: 'bucket', id: 'their-bucket', name: 'their-files', labels: {}, parent: storage });
    const out = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(out.left.map((l) => l.id).sort()).toEqual(['person', storage, 'their-bucket'].sort());
    expect(out.removed.map((r) => r.kind).sort()).toEqual(['bucket', 'disk', 'disk', 'network', 'server', 'server', 'user', 'user']);
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(w.cloud.resources.map((r) => r.id).sort()).toEqual(['person', storage, 'their-bucket'].sort());
  });

  it('goes on past a removal that fails, records it, and keeps the token while something remains', async () => {
    const w = await finished();
    const idOf = (key: string) => w.store.get(RUN)!.steps.find((s) => s.key === key)!.id!;
    const server = idOf('server-1');
    w.cloud.failOnce.add(`remove:${server}`);
    const first = await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(first.failed).toEqual([
      { kind: 'server', id: server, error: 'the provider answered http-500' },
      { kind: 'network', id: idOf('network'), error: 'the provider answered http-409' },
    ]);
    expect(first.removed.map((r) => r.kind)).toEqual(['server', 'disk', 'user', 'user', 'storage']);
    expect(first.remaining.map((r) => r.id)).toEqual([server, expect.stringMatching(/^disk-/), idOf('network')]);
    expect(first.token).toBe('not-revoked');
    expect(w.logs).toContainEqual(expect.objectContaining({ operation: 'regionUndo', kind: 'server', id: server }));
    // The network could not go while the server held it; the next undo removes them.
    expect(await w.undoing(w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });

  it('cannot use a token the run already revoked: every call is refused, and a new token works', async () => {
    const w = await finished();
    await expect(w.provider.labelled('server', RUN)).rejects.toEqual(new ProviderError('unauthorized'));
    const stale = await w.undoing(w.undoDeps(TOKEN));
    expect(stale).toMatchObject({ token: 'not-revoked', removed: [] });
    expect(stale.failed.map((f) => f.error)).toContain('the provider answered unauthorized');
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
