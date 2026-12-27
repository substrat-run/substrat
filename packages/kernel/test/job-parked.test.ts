import { describe, expect, it } from 'vitest';
import type { ScopeStub } from '../src/scope-host.js';
import { JOB_DEFER_MS, JOB_NOT_PLACED_NOTE, JOB_RUN_PARK_MS, runDueJobRuns, type JobRegistration, type JobRunRow } from '../src/job-run.js';
import { memoryJobStore } from './job-store-memory.js';

// #3823: a run whose pass waits for a slot is parked an hour, never for good.
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const waiting = (over: Partial<JobRunRow> = {}): JobRunRow => ({
  id: 'r1',
  module_id: '@test/jobs',
  job: 'job',
  instance: 'r1',
  payload: '{}',
  subject_id: null,
  status: 'running',
  cursor: null,
  counters: '{}',
  attempts: 0,
  last_error: null,
  started_at: iso(T0),
  updated_at: iso(T0),
  next_attempt_at: iso(T0 + JOB_RUN_PARK_MS),
  ended_at: null,
  lease_owner: null,
  queued_at: iso(T0),
  ...over,
});
type Mem = ReturnType<typeof memoryJobStore>;
const drive = (mem: Mem, at: number, registration: JobRegistration | undefined, declared = true) =>
  runDueJobRuns({
    store: mem.store,
    handlerFor: () => registration,
    declared: () => declared,
    now: () => iso(at),
    monotonic: () => at,
    openScope: async () => ({}) as ScopeStub,
  });

describe('a run parked for a slot comes due by itself', () => {
  it('is run by code that does not know the queue (an app rolled back), an hour on', async () => {
    const mem = memoryJobStore([waiting()]);
    let ran = 0;
    const old: JobRegistration = { handler: async () => ((ran += 1), { done: true }) };
    expect(await drive(mem, T0 + JOB_RUN_PARK_MS - 1, old)).toMatchObject({ attempted: 0 });
    expect(await drive(mem, T0 + JOB_RUN_PARK_MS + 1, old)).toMatchObject({ completed: 1 });
    expect(ran).toBe(1);
  });

  it('ends with the words a job nobody places gets, when a promote took the job away', async () => {
    const mem = memoryJobStore([waiting()]);
    expect(await drive(mem, T0 + JOB_RUN_PARK_MS + 1, undefined)).toMatchObject({ failed: 1 });
    expect([...mem.table.values()][0]).toMatchObject({ status: 'failed', last_error: JOB_NOT_PLACED_NOTE });
  });

  it('is parked an hour when a store frees what it parks, and a minute when it does not', async () => {
    const refuse = (parks: boolean): JobRegistration => ({ handler: async () => ({ done: true }), admit: async () => 'at capacity', slots: 2, parks: () => parks });
    const fresh = () => memoryJobStore([waiting({ next_attempt_at: null, queued_at: null, started_at: iso(T0 - 1_000) })]);
    const a = fresh();
    expect(await drive(a, T0, refuse(true))).toMatchObject({ deferred: 1 });
    expect([...a.table.values()][0]!.next_attempt_at).toBe(iso(T0 + JOB_RUN_PARK_MS));
    const b = fresh();
    await drive(b, T0, refuse(false));
    expect([...b.table.values()][0]!.next_attempt_at).toBe(iso(T0 + JOB_DEFER_MS));
  });

  it('leaves the queue when its pass fails, and stays in it when its pass is only deferred', async () => {
    const patches: { status: string; leavesQueue?: boolean }[] = [];
    const run = async (handler: JobRegistration['handler'], admit?: JobRegistration['admit']) => {
      const mem = memoryJobStore([waiting({ next_attempt_at: null })]);
      const store = { ...mem.store, patch: async (id: string, p: Parameters<Mem['store']['patch']>[1], owner?: string) => (patches.push(p), mem.store.patch(id, p, owner)) };
      await drive({ ...mem, store } as Mem, T0, { handler, slots: 2, ...(admit ? { admit } : {}) });
    };
    await run(async () => { throw new Error('the store failed'); });
    await run(async () => ({ done: true }), async () => 'at capacity');
    // A failed pass is in backoff, not waiting; a refused one still waits.
    expect(patches).toEqual([expect.objectContaining({ status: 'running', leavesQueue: true }), expect.not.objectContaining({ leavesQueue: true })]);
  });
});
