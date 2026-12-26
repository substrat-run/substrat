/**
 * A schedule run that went ok and did nothing is held back by the scope that files its sweep report,
 * and counted: at most one row per schedule per `SWEEP_IDLE_HOLD_MS` while nothing changes
 * (`holdIdleRuns`). Every other run is filed at once and carries the count.
 *
 * The budget: a held run writes one key-value row and no SQL row; a filed one writes the report's
 * intent as before, plus its key-value row.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SWEEP_IDLE_HOLD_MS, scopeId, type SweepRunsPayload } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { HELD_RUNS_PREFIX, type HeldRuns } from '../src/scope-do.js';
import { countRowsWritten, useStorage } from './rows-written.js';

const OP = 'sched/tick';
type Entry = SweepRunsPayload['entries'][number];
interface Sweeps {
  enqueueSweepRuns(payload: string, requestedBy: string): Promise<string | null>;
}

const scope = () => env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(scopeId.parse(ulid())));
const at = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString() as Entry['at'];
const ok = (idle: boolean, when = at()): Entry => ({ kind: 'schedule', operation: OP, outcome: 'ok', at: when, ...(idle ? { idle: true as const } : {}) });

/** File one report through the object's own door, counting what it writes: SQL rows by table, key-value puts. */
async function file(stub: DurableObjectStub, entries: Entry[], version: string | null = 'v1') {
  return runInDurableObject(stub, async (instance, state) => {
    useStorage(state.storage);
    const rows = countRowsWritten();
    rows.take();
    const kv = state.storage.kv;
    const put = kv.put.bind(kv);
    let kvPuts = 0;
    kv.put = ((key: string, value: unknown) => {
      kvPuts += 1;
      return put(key, value);
    }) as typeof kv.put;
    try {
      const id = await (instance as unknown as Sweeps).enqueueSweepRuns(JSON.stringify({ version, entries }), '{"system":"scope-sweeper"}');
      const written = Object.fromEntries(Object.entries(rows.take()).filter(([k]) => k.startsWith('scope ')).map(([k, n]) => [k.slice(6), n]));
      return { id, written, kvPuts };
    } finally {
      kv.put = put;
    }
  });
}

/** Every sweep report the scope has filed, oldest first, as its entries. */
const reports = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec(`SELECT payload FROM _substrat_platform_requests WHERE kind = 'sweep-runs' ORDER BY id`).toArray() as { payload: string }[]).map(
      (r) => (JSON.parse(r.payload) as SweepRunsPayload).entries,
    ),
  );

const moveFiledBack = (stub: DurableObjectStub, ms: number) =>
  runInDurableObject(stub, (_i, state) => {
    const held = state.storage.kv.get<HeldRuns>(`${HELD_RUNS_PREFIX}${OP}`)!;
    state.storage.kv.put(`${HELD_RUNS_PREFIX}${OP}`, { ...held, filedAt: held.filedAt - ms });
  });

it('holds idle ok runs after a filed one, writing one key-value row each, and files their count with the next run that did something', async () => {
  const s = scope();
  // The first run is filed: nothing was filed for the schedule before it.
  const first = await file(s, [ok(true, at(3))]);
  expect(first.id).not.toBeNull();
  // A filed report writes what it wrote before (the intent row with its indexes, the write revision),
  // and one key-value row more: the schedule's last filed row.
  expect({ written: first.written, kvPuts: first.kvPuts }).toEqual({ written: { _substrat_meta: 2, _substrat_platform_requests: 3 }, kvPuts: 1 });
  // The next two are held: no report, no SQL row, one key-value row each.
  for (const m of [2, 1]) {
    const held = await file(s, [ok(true, at(m))]);
    expect(held).toEqual({ id: null, written: {}, kvPuts: 1 });
  }
  // A run that did something is filed at once, standing for the two held and itself.
  await file(s, [ok(false)]);
  const filed = await reports(s);
  expect(filed).toHaveLength(2);
  expect(filed[0]).toEqual([{ kind: 'schedule', operation: OP, outcome: 'ok', at: filed[0]![0]!.at }]);
  expect(filed[1]).toEqual([expect.objectContaining({ outcome: 'ok', runs: 3, firstAt: filed[1]![0]!.firstAt })]);
  expect(Date.parse(filed[1]![0]!.firstAt!)).toBeLessThan(Date.parse(filed[1]![0]!.at));
  // No entry is ever filed with the sender's `idle` word on it.
  expect(filed.flat().some((e) => 'idle' in e)).toBe(false);
});

it('files a failure at once after one ok entry for the held runs, and the first ok after it at once', async () => {
  const s = scope();
  await file(s, [ok(true, at(3))]);
  await file(s, [ok(true, at(2))]);
  await file(s, [ok(true, at(1))]);
  await file(s, [{ kind: 'schedule', operation: OP, outcome: 'failed', at: at(), error: 'the provider is down' }]);
  const idleAfter = await file(s, [ok(true)]);
  expect(idleAfter.id).not.toBeNull();
  const filed = await reports(s);
  expect(filed.map((r) => r.map((e) => [e.outcome, e.runs ?? 1]))).toEqual([[['ok', 1]], [['ok', 2], ['failed', 1]], [['ok', 1]]]);
});

it('files an idle run once the window since the last row has passed, and under a new version', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  expect((await file(s, [ok(true)])).id).toBeNull();
  await moveFiledBack(s, SWEEP_IDLE_HOLD_MS);
  const late = await file(s, [ok(true)]);
  expect(late.id).not.toBeNull();
  expect((await reports(s))[1]).toEqual([expect.objectContaining({ outcome: 'ok', runs: 2 })]);
  expect((await file(s, [ok(true)], 'v2')).id).not.toBeNull();
});

it('passes a pulse (a reason-less skip) and other kinds untouched, and holds nothing for them', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  const pulse: Entry = { kind: 'schedule', operation: OP, outcome: 'skipped', at: at() };
  const out = await file(s, [ok(true), pulse]);
  expect(out.id).not.toBeNull();
  expect((await reports(s))[1]).toEqual([pulse]);
  // The held run is still counted, and goes out with the next filed run.
  await file(s, [ok(false)]);
  expect((await reports(s))[2]).toEqual([expect.objectContaining({ runs: 2 })]);
});
