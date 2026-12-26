import { describe, expect, it } from 'vitest';
import {
  NODE_FIREWALL, plan, PRICES_NOT_IN_THE_API, provisionForm, REGION_NODES_DEFAULT, REGION_SERVER_PLAN_DEFAULT, resourceName, stepsOf, stillCosting,
} from '../src/region-provision/plan.js';
import { guardedProvider, ProviderError, RUN_LABEL, type ResourceKind } from '../src/region-provision/provider.js';
import {
  advance, attempt, runState, startRun, stopRun, undo, UndoRefused, UNCERTAIN_CAP, type RunDeps, type RunRecord, type UndoDeps,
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
  const registered: unknown[] = [];
  /** What the storer holds: written by `persist` before each create, and after each step by `drive`. */
  const store: { record?: RunRecord } = {};
  const live: string[] = [];
  const deps: RunDeps = {
    provider,
    vault,
    persist: async (record) => void (store.record = structuredClone(record)),
    otherLiveRuns: async () => live,
    now: () => new Date(clock.t),
    log: (line) => void logs.push(line),
    settle: SETTLE,
    register: async (input) => void registered.push(input),
  };
  const undoDeps = (token = TOKEN, serves = false): UndoDeps => ({
    provider: guardedProvider(cloud.as(token), token), serves: async () => serves, log: (line) => void logs.push(line), now: deps.now, settle: SETTLE,
  });
  return { cloud, provider, vault, clock, logs, registered, store, live, deps, undoDeps };
}
type World = ReturnType<typeof world>;

/** Advance until the run is no longer running, storing each step and 30 s of clock per attempt. */
async function drive(record: RunRecord, w: World, until?: (r: RunRecord) => boolean): Promise<RunRecord> {
  for (let i = 0; i < 300; i++) {
    if (runState(record) !== 'running' || until?.(record)) return record;
    record = await advance(record, w.deps);
    w.store.record = record;
    w.clock.t += 30_000;
  }
  throw new Error('the run did not finish');
}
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
    w.cloud.plant({ kind: 'disk', id: 'old-disk', name: 'old-disk', labels: {}, parent: 'old-server', sizeGb: 50 });
    w.cloud.plant({ kind: 'server', id: 'stranger', name: resourceName(OTHER, 'server-2'), labels: {} });
    const earlier = await stillCosting(w.provider, PRICES, [{ runId: OTHER, form }]);
    expect(earlier).toEqual({ monthly: '26.208' });
    expect(plan(form, PRICES, '26.208')).toMatchObject({ ok: false, refused: 'over-ceiling', totalMonthly: '83.624', ceilingMonthly: '60' });
  });

  it('defaults to two nodes of the one named size', () => {
    expect(stepsOf(form).filter((s) => s.kind === 'server').map((s) => s.config.plan)).toEqual(Array(REGION_NODES_DEFAULT).fill(REGION_SERVER_PLAN_DEFAULT));
  });
});

describe('a run', () => {
  it('finishes through a failure at every create, the price list and the revoke, with one of everything and both firewalls set', async () => {
    const w = world();
    for (const s of stepsOf(form)) w.cloud.failOnce.add(`create:${resourceName(RUN, s.key)}`);
    w.cloud.failOnce.add('prices');
    w.cloud.failOnce.add('revoke');
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('done');
    expect(counts(w.cloud)).toEqual(EXPECTED);
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.registered).toHaveLength(1);
    expect([...w.cloud.firewalls.values()]).toEqual([NODE_FIREWALL, NODE_FIREWALL]);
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
  });

  it('never makes a second one when the process ends between a create and its record (finding 1): the stored step says creating', async () => {
    const w = world();
    let record = await drive(startRun(RUN, form), w, stepDone('storage'));
    // A list that lags inside the settle window: before this fix the stored step said `waiting`, and the
    // next attempt created again at once. A lag beyond the window is what `UNCERTAIN_SETTLE` is sized against.
    w.cloud.listLag = SETTLE.lists - 1;
    await attempt(record, 'bucket', w.deps); // the bucket is made; its answer is never stored
    expect(w.store.record!.steps.find((s) => s.key === 'bucket')).toMatchObject({ status: 'creating', failedCreates: 1 });
    record = await drive(w.store.record!, w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.duplicates).toEqual([]);
    expect(w.cloud.count('bucket', RUN)).toBe(1);
  });

  it(`stops and asks a person after ${UNCERTAIN_CAP} creates of one step that were not seen to succeed`, async () => {
    const w = world();
    w.cloud.failAlways.add(`create:${resourceName(RUN, 'network')}`);
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('refused');
    expect(record.steps.find((s) => s.key === 'network')).toMatchObject({ status: 'refused', failedCreates: UNCERTAIN_CAP, error: expect.stringMatching(/a person looks/) });
    expect(w.cloud.count('network', RUN) + w.cloud.count('server', RUN)).toBe(0);
  });

  it('refuses while another run of the region is live, so two runs cannot each pass the ceiling (finding 5)', async () => {
    const w = world();
    const first = await advance(startRun(RUN, form), w.deps);
    w.live.push(RUN);
    const second = await drive(startRun(OTHER, form), w);
    expect(second.steps[0]).toMatchObject({ key: 'check', status: 'refused', error: expect.stringMatching(/live: one run at a time/) });
    w.live.length = 0;
    expect(runState(await drive(first, w))).toBe('done');
    expect(w.cloud.count('server', RUN) + w.cloud.count('server', OTHER)).toBe(2);
  });

  it('replaces a key whose secret the vault did not keep, and records our words, never the vault\'s', async () => {
    const w = world();
    w.vault.echoSecret = true;
    w.vault.failPut.add(resourceName(RUN, 'key-deploy'));
    const record = await drive(startRun(RUN, form), w);
    expect(runState(record)).toBe('done');
    expect(w.cloud.count('access-key', RUN)).toBe(2);
    const seen = JSON.stringify({ logs: w.logs, stored: w.store.record });
    expect(seen).toContain('the vault did not keep the key secret');
    expect(seen).not.toMatch(/key-secret-|write refused/);
  });
});

describe('undo', () => {
  const finished = async () => {
    const w = world();
    const record = await drive(startRun(RUN, form), w);
    return { w, record: stopRun(record, 'a person asked') };
  };

  it('is refused on a run that is not stopped, and a stopped run makes nothing more (finding 2)', async () => {
    const w = world();
    const record = await drive(startRun(RUN, form), w, stepDone('network'));
    await expect(undo(record, w.undoDeps())).rejects.toBeInstanceOf(UndoRefused);
    const stopped = stopRun(record, 'a person asked');
    expect(await advance(stopped, w.deps)).toBe(stopped);
    const out = await undo(stopped, w.undoDeps(), { deleteBucket: true });
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(counts(w.cloud)).toEqual(Object.fromEntries(KINDS.map((k) => [k, 0])));
    expect(w.registered).toEqual([]);
  });

  it('waits out a step that may have made something, needs the person to accept it, and then keeps the token (finding 3)', async () => {
    const w = world();
    let record = await drive(startRun(RUN, form), w, stepDone('network'));
    w.cloud.listLag = 6;
    w.cloud.loseAnswer.add(resourceName(RUN, 'server-1'));
    record = stopRun(await advance(record, w.deps), 'a person asked');
    expect(record.steps.find((s) => s.key === 'server-1')?.status).toBe('uncertain');
    await expect(undo(record, w.undoDeps(), { deleteBucket: true })).rejects.toThrow(/may still show what it made until/);
    w.clock.t += SETTLE.ms;
    await expect(undo(record, w.undoDeps(), { deleteBucket: true })).rejects.toThrow(/confirm the undo without them/);
    const first = await undo(record, w.undoDeps(), { deleteBucket: true, acceptUnaccounted: true });
    expect(first).toMatchObject({ unaccounted: ['server-1'], token: 'not-revoked' });
    expect(w.cloud.revoked.size).toBe(0);
    // The server shows up once the list catches up; the token still works, so a later undo removes it.
    const second = await undo(record, w.undoDeps(), { deleteBucket: true, acceptUnaccounted: true });
    expect(second.removed.map((r) => r.kind)).toContain('server');
    expect(w.cloud.count('server', RUN) + w.cloud.count('disk', RUN)).toBe(0);
  });

  it('asks about the run\'s own region, never one the caller names (finding 4)', async () => {
    const { w, record } = await finished();
    const asked: string[] = [];
    const total = w.cloud.resources.length;
    await expect(undo(record, { ...w.undoDeps(), serves: async (id) => (asked.push(id), true) })).rejects.toBeInstanceOf(UndoRefused);
    expect(asked).toEqual(['eu-test']);
    expect(w.cloud.resources).toHaveLength(total);
  });

  it('removes only what carries the run\'s exact label, keeps the bucket unless asked, and removes the users and keys either way', async () => {
    const { w, record } = await finished();
    w.cloud.plant({ kind: 'server', id: 'neighbour', name: resourceName(NEIGHBOUR, 'server-1'), labels: { [RUN_LABEL]: NEIGHBOUR } });
    w.cloud.plant({ kind: 'network', id: 'stranger', name: resourceName(RUN, 'network'), labels: {} });
    const out = await undo(record, w.undoDeps(NEW_TOKEN));
    expect(out).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
    expect(out.kept.map((r) => r.kind)).toEqual(['storage', 'bucket']);
    expect(counts(w.cloud)).toEqual({ storage: 1, bucket: 1, user: 0, 'access-key': 0, network: 0, server: 0, disk: 0 });
    expect(w.cloud.resources.map((r) => r.id)).toEqual(expect.arrayContaining(['neighbour', 'stranger']));
  });

  it('goes on past a removal that fails, records it, and keeps the token while something remains', async () => {
    const { w, record } = await finished();
    const server = record.steps.find((s) => s.key === 'server-1')!.id!;
    w.cloud.failOnce.add(`remove:${server}`);
    const first = await undo(record, w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    const network = record.steps.find((s) => s.key === 'network')!.id!;
    expect(first.failed).toEqual([
      { kind: 'server', id: server, error: 'the provider answered http-500' },
      { kind: 'network', id: network, error: 'the provider answered http-409' },
    ]);
    expect(first.removed.map((r) => r.kind)).toEqual(['server', 'storage']);
    expect(first.remaining.map((r) => r.id)).toEqual([server, network]);
    expect(first.token).toBe('not-revoked');
    expect(w.logs).toContainEqual(expect.objectContaining({ operation: 'regionUndo', kind: 'server', id: server }));
    // The network could not go while the server held it; the next undo removes both.
    const second = await undo(record, w.undoDeps(NEW_TOKEN), { deleteBucket: true });
    expect(second).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });

  it('cannot use a token the run already revoked: every call is refused, and a new token works', async () => {
    const { w, record } = await finished();
    await expect(w.provider.labelled('server', RUN)).rejects.toEqual(new ProviderError('unauthorized'));
    const stale = await undo(record, w.undoDeps(TOKEN));
    expect(stale).toMatchObject({ token: 'not-revoked', removed: [] });
    expect(stale.failed.map((f) => f.error)).toContain('the provider answered unauthorized');
    expect(await undo(record, w.undoDeps(NEW_TOKEN), { deleteBucket: true })).toMatchObject({ failed: [], remaining: [], token: 'revoked' });
  });
});

it('keeps the token out of every log line, record, plan and answer, also when the provider repeats it in its text, a label key, another case or base64', async () => {
  const w = world({ echoToken: true });
  for (const s of stepsOf(form)) w.cloud.failOnce.add(`create:${resourceName(RUN, s.key)}`);
  w.cloud.loseAnswer.add(resourceName(RUN, 'server-2'));
  w.cloud.failOnce.add('prices');
  const record = await drive(startRun(RUN, form), w);
  expect(runState(record)).toBe('done');
  const basic = btoa(`someone:${TOKEN}`);
  const echoing = guardedProvider({ ...w.cloud.as(NEW_TOKEN), labelled: async () => [{ kind: 'server', id: 's', name: basic, labels: { [TOKEN.toUpperCase()]: btoa(TOKEN) } }] }, TOKEN);
  const answered = await echoing.labelled('server', RUN);
  const thrown: string[] = [];
  await w.provider.remove('server', 'no-such-server').catch((e: unknown) => thrown.push(e instanceof Error ? `${e.message} ${e.stack ?? ''}` : String(e)));
  const seen = JSON.stringify({ logs: w.logs, record, stored: w.store.record, plan: plan(form, await w.cloud.as(NEW_TOKEN).prices('zone-1')), answered, listed: await guardedProvider(w.cloud.as(NEW_TOKEN), NEW_TOKEN).labelled('server', RUN), thrown });
  expect(thrown).toHaveLength(1);
  expect(seen).toContain('[redacted]');
  for (const repeated of [TOKEN, TOKEN.toUpperCase(), NEW_TOKEN, NEW_TOKEN.toUpperCase(), btoa(TOKEN), basic]) expect(seen).not.toContain(repeated);
});
