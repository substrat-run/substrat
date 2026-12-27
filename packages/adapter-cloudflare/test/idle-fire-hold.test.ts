/**
 * A schedule run that went ok and did nothing is held back by the scope that files its sweep report:
 * at most one row per schedule per `SWEEP_IDLE_HOLD_MS` while nothing changes (`holdIdleRuns`). Every
 * other run is filed at once.
 *
 * The budget: a held run writes nothing (its run is in `_substrat_schedule_state.last_run_at`); a filed
 * one writes the report's intent as before, plus one key-value row, the schedule's last filed row.
 * What is filed is exactly the entries a scope filed before, less the held ones: no field a control
 * plane, old or new, has to know.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SWEEP_IDLE_HOLD_LEGACY_MS, SWEEP_IDLE_HOLD_MS, SWEEP_IDLE_HOLD_SLACK_MS, scopeId, sweepRunsPayload, type SweepRunsPayload } from '@substrat-run/contracts';
import { ulid, type ScheduleRunReport } from '@substrat-run/kernel';
import { LAST_FILED_PREFIX, type LastFiled } from '../src/scope-do.js';
import { scheduleRunEntries } from '../src/scope-sweeper-do.js';
import { countRowsWritten, useStorage } from './rows-written.js';

const OP = 'sched/tick';
type Entry = SweepRunsPayload['entries'][number];
interface Sweeps {
  enqueueSweepRuns(payload: string, requestedBy: string): Promise<string | null>;
}

const scope = () => env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(scopeId.parse(ulid())));
const at = (minutesAgo = 0) => new Date(Date.now() - minutesAgo * 60_000).toISOString() as Entry['at'];
const ok = (idle: boolean, when = at()): Entry => ({ kind: 'schedule', operation: OP, outcome: 'ok', at: when, ...(idle ? { idle: true as const } : {}) });
const failed = (): Entry => ({ kind: 'schedule', operation: OP, outcome: 'failed', at: at(), error: 'the provider is down' });

/** File one report through the object's own door, counting what it writes: SQL rows by table, key-value puts. */
async function file(stub: DurableObjectStub, entries: Entry[], version: string | null = 'v1', idlePulse = true) {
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
      const id = await (instance as unknown as Sweeps).enqueueSweepRuns(JSON.stringify({ version, entries, ...(idlePulse ? { idlePulse: true } : {}) }), '{"system":"scope-sweeper"}');
      const written = Object.fromEntries(Object.entries(rows.take()).filter(([k]) => k.startsWith('scope ')).map(([k, n]) => [k.slice(6), n]));
      return { id, written, kvPuts };
    } finally {
      kv.put = put;
    }
  });
}

/** Every sweep report the scope has filed, oldest first, as stored. */
const reports = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec(`SELECT payload FROM _substrat_platform_requests WHERE kind = 'sweep-runs' ORDER BY id`).toArray() as { payload: string }[]).map(
      (r) => JSON.parse(r.payload) as SweepRunsPayload,
    ),
  );
const outcomes = async (stub: DurableObjectStub) => (await reports(stub)).map((r) => r.entries.map((e) => e.outcome));

const moveFiledBack = (stub: DurableObjectStub, ms: number) =>
  runInDurableObject(stub, (_i, state) => {
    const last = state.storage.kv.get<LastFiled>(`${LAST_FILED_PREFIX}${OP}`)!;
    state.storage.kv.put(`${LAST_FILED_PREFIX}${OP}`, { ...last, at: last.at - ms });
  });

it('files the first idle run, holds the next ones writing nothing at all, and files a run that did something at once', async () => {
  const s = scope();
  const first = await file(s, [ok(true, at(3))]);
  expect(first.id).not.toBeNull();
  // A filed report writes what it wrote before (the intent row with its indexes, the write revision),
  // and one key-value row more: the schedule's last filed row.
  expect({ written: first.written, kvPuts: first.kvPuts }).toEqual({ written: { _substrat_meta: 2, _substrat_platform_requests: 3 }, kvPuts: 1 });
  for (const m of [2, 1]) expect(await file(s, [ok(true, at(m))])).toEqual({ id: null, written: {}, kvPuts: 0 });
  expect((await file(s, [ok(false)])).id).not.toBeNull();
  expect(await outcomes(s)).toEqual([['ok'], ['ok']]);
});

it('files exactly the entries a scope filed before, less the held ones: what any control plane reads as it did', async () => {
  const s = scope();
  const pulse: Entry = { kind: 'schedule', operation: 'sched/other', outcome: 'skipped', at: at() };
  await file(s, [ok(true, at(1)), pulse]);
  const failure = failed();
  await file(s, [ok(true), failure]);
  const [one, two] = await reports(s);
  // The sender's `idle` word never leaves the scope; nothing else is added.
  expect(one).toEqual({ version: 'v1', entries: [{ kind: 'schedule', operation: OP, outcome: 'ok', at: one!.entries[0]!.at }, pulse] });
  expect(two).toEqual({ version: 'v1', entries: [failure] });
  for (const r of [one, two]) expect(sweepRunsPayload.parse(r)).toEqual(r);
});

it('files a failure, the first ok after it, a new version and a run past the window at once', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  await file(s, [failed()]);
  expect((await file(s, [ok(true)])).id).not.toBeNull();
  expect((await file(s, [ok(true)])).id).toBeNull();
  expect((await file(s, [ok(true)], 'v2')).id).not.toBeNull();
  await moveFiledBack(s, SWEEP_IDLE_HOLD_MS);
  expect((await file(s, [ok(true)], 'v2')).id).not.toBeNull();
  expect(await outcomes(s)).toEqual([['ok'], ['failed'], ['ok'], ['ok'], ['ok']]);
});

it('passes a pulse (a reason-less skip) untouched, and it moves no mark', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  const pulse: Entry = { kind: 'schedule', operation: OP, outcome: 'skipped', at: at() };
  expect((await file(s, [ok(true), pulse])).id).not.toBeNull();
  expect((await reports(s))[1]!.entries).toEqual([pulse]);
  expect((await file(s, [ok(true)])).id).toBeNull();
});

it('a report whose row cannot be written moves no mark, so the next idle run is filed', async () => {
  const s = scope();
  const refused = await runInDurableObject(s, async (instance, state) => {
    // The object reaches its storage's SQL through a wrapper over this one, so the refusal goes here.
    const sql = state.storage.sql;
    const exec = sql.exec;
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      if (query.includes('INSERT INTO _substrat_platform_requests')) throw new Error('the row cannot be written');
      return exec.call(sql, query, ...bindings);
    }) as typeof sql.exec;
    try {
      await (instance as unknown as Sweeps).enqueueSweepRuns(JSON.stringify({ version: 'v1', entries: [ok(true)] }), '{"system":"scope-sweeper"}');
      return null;
    } catch (err) {
      return (err as Error).message;
    } finally {
      sql.exec = exec;
    }
  });
  expect(refused).toBe('the row cannot be written');
  expect(await runInDurableObject(s, (_i, state) => state.storage.kv.get(`${LAST_FILED_PREFIX}${OP}`))).toBeUndefined();
  expect((await file(s, [ok(true)])).id).not.toBeNull();
  expect(await outcomes(s)).toEqual([['ok']]);
});

it('the sweeper marks idle exactly the runs `idleRuns` names by position, and only an ok one: anything else files the run as today', () => {
  const when = at();
  const report = (idleRuns?: number[]): ScheduleRunReport => ({
    fired: 3,
    skipped: 0,
    failed: 1,
    errors: [{ operation: 'sched/d', error: 'the provider is down' }],
    runs: [
      { operation: 'sched/a', outcome: 'ok' },
      { operation: 'sched/b', outcome: 'ok' },
      { operation: 'sched/c', outcome: 'ok' },
      { operation: 'sched/d', outcome: 'failed' },
    ],
    ...(idleRuns ? { idleRuns } : {}),
  });
  const filed: Entry[] = [
    { kind: 'schedule', operation: 'sched/a', outcome: 'ok', at: when },
    { kind: 'schedule', operation: 'sched/b', outcome: 'ok', at: when },
    { kind: 'schedule', operation: 'sched/c', outcome: 'ok', at: when },
    { kind: 'schedule', operation: 'sched/d', outcome: 'failed', at: when, error: 'the provider is down' },
  ];
  // The middle run is idle and its neighbours are not: the mark lands on that run and no other.
  expect(scheduleRunEntries(report([1]), when)).toEqual({ entries: filed.map((e, i) => (i === 1 ? { ...e, idle: true } : e)), unreasoned: false });
  // No field (a host from before it), an index out of range, a negative one, one naming the failed run:
  // nothing is marked, every run is filed as it always was.
  for (const idleRuns of [undefined, [], [4], [-1], [3]]) expect(scheduleRunEntries(report(idleRuns), when)).toEqual({ entries: filed, unreasoned: false });
});

it('a scope never holds a failed run, even one the sender marked idle', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  expect((await file(s, [{ ...failed(), idle: true }])).id).not.toBeNull();
  expect(await outcomes(s)).toEqual([['ok'], ['failed']]);
});

it('version skew files every run, both ways', async () => {
  // An older sweeper with this scope: it sends no `idle`, so nothing is held, however often it reports.
  const s = scope();
  for (let i = 0; i < 3; i++) expect((await file(s, [ok(false)])).id).not.toBeNull();
  expect(await outcomes(s)).toEqual([['ok'], ['ok'], ['ok']]);
  // This sweeper with an older scope: that scope files the report as it came, `idle` included. Each
  // entry still parses as a sweep run (the schema strips no entry over a key it does not hold) and is
  // drained as a row, so no run is lost; an older control plane's schema, without the key, drops it.
  const asSent = { version: 'v1', entries: [ok(true), ok(true), failed()] };
  expect(sweepRunsPayload.parse(asSent).entries.map((e) => e.outcome)).toEqual(['ok', 'ok', 'failed']);
});

it('holds for the long window only when its sweeper says it pulses idle-only passes, and for the old one otherwise', async () => {
  const legacy = scope();
  await file(legacy, [ok(true)], 'v1', false);
  await moveFiledBack(legacy, SWEEP_IDLE_HOLD_LEGACY_MS - 60_000);
  expect((await file(legacy, [ok(true)], 'v1', false)).id).toBeNull();
  await moveFiledBack(legacy, 60_000);
  expect((await file(legacy, [ok(true)], 'v1', false)).id).not.toBeNull();
  // The same age, from a sweeper that says it pulses: held.
  const pulsed = scope();
  await file(pulsed, [ok(true)]);
  await moveFiledBack(pulsed, SWEEP_IDLE_HOLD_LEGACY_MS + 60_000);
  expect((await file(pulsed, [ok(true)])).id).toBeNull();
});

it('files the run due one window after a filing, whatever a pass did to the two instants: held only while younger than the window less a pass', async () => {
  const s = scope();
  await file(s, [ok(true)]);
  await moveFiledBack(s, SWEEP_IDLE_HOLD_MS - SWEEP_IDLE_HOLD_SLACK_MS - 5_000);
  expect((await file(s, [ok(true)])).id).toBeNull();
  await moveFiledBack(s, 10_000);
  expect((await file(s, [ok(true)])).id).not.toBeNull();
});
