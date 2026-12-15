import { describe, expect, it } from 'vitest';
import type { ScopeStub } from '../src/scope-host.js';
import { PROCESS_WAIT_RECHECK_MS, assertProcessDeclaration, processDueBy } from '../src/process.js';
import { runDueJobRuns, type JobRunRow } from '../src/job-run.js';
import { memoryJobStore } from './job-store-memory.js';

/**
 * Process v1, rule 11: a parked run is due again by its recorded deadline only while the scope runs
 * under the resume switch. Off, the step re-check ignores a deadline, so a run parked past one would
 * be due at once on every drive (on a Durable Object, an alarm that keeps re-arming): it waits for its
 * hourly re-check instead.
 */
const T0 = Date.parse('2026-12-07T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const DEADLINE = iso(T0 - 1_000);

function holdless(over: Partial<JobRunRow> = {}): JobRunRow {
  return {
    id: 'r1',
    module_id: '@test/process',
    job: 'proc',
    instance: 'i1',
    payload: '{}',
    subject_id: null,
    status: 'running',
    cursor: null,
    counters: '{}',
    attempts: 0,
    last_error: null,
    started_at: iso(T0 - 60_000),
    updated_at: iso(T0 - 60_000),
    next_attempt_at: iso(T0 - 1),
    ended_at: null,
    lease_owner: null,
    started_by: 'p1',
    hold_terms: JSON.stringify({ also: [], admits: [], deadline: DEADLINE }),
    ...over,
  };
}

/** Drives one pass of a process that waits for an approval nobody gave, and reads where it parked. */
async function parkedAt(row: JobRunRow, resume: boolean | undefined): Promise<{ next: string | null; asked: number }> {
  const { store, table } = memoryJobStore([row]);
  let asked = 0;
  const report = await runDueJobRuns({
    store,
    handlerFor: () => ({
      handler: async (pass) => {
        await pass.approval('sign');
        return { done: true };
      },
      retry: { maxAttempts: 3, baseDelayMs: 1_000 },
    }),
    now: () => iso(T0),
    monotonic: () => T0,
    openScope: async () => ({}) as ScopeStub,
    process: () => ({
      approvals: new Set(['sign']),
      openAs: async () => ({}) as ScopeStub,
      openCompensation: async () => ({}) as ScopeStub,
      ...(resume === undefined
        ? {}
        : {
            resume: async () => {
              asked += 1;
              return resume;
            },
          }),
    }),
  });
  expect(report).toMatchObject({ waiting: 1 });
  return { next: table.get(row.id)!.next_attempt_at, asked };
}

describe('process v1: a parked run is due by its deadline only under the resume switch', () => {
  it('reads the deadline only when resume is on, and a hold always', () => {
    const run = { hold_until: null, hold_terms: JSON.stringify({ also: [], admits: [], deadline: DEADLINE }) };
    expect(processDueBy(run, true)).toBe(DEADLINE);
    expect(processDueBy(run, false)).toBeNull();
    expect(processDueBy({ ...run, hold_until: iso(T0 + 5_000) }, false)).toBe(iso(T0 + 5_000));
  });

  it('parks a run past its deadline for the hourly re-check when the scope says the switch is off, and by the deadline when on', async () => {
    expect(await parkedAt(holdless(), false)).toEqual({ next: iso(T0 + PROCESS_WAIT_RECHECK_MS), asked: 1 });
    expect(await parkedAt(holdless(), true)).toEqual({ next: DEADLINE, asked: 1 });
    // A host that gives no answer is off.
    expect((await parkedAt(holdless(), undefined)).next).toBe(iso(T0 + PROCESS_WAIT_RECHECK_MS));
  });

  it('does not ask the scope for a run that holds something, or records no deadline', async () => {
    const held = holdless({ hold_entity_type: 'doc', hold_entity_id: 'd1', hold_until: iso(T0 + 5_000), hold_terms: null });
    expect(await parkedAt(held, true)).toEqual({ next: iso(T0 + 5_000), asked: 0 });
    expect(await parkedAt(holdless({ hold_terms: null }), true)).toEqual({ next: iso(T0 + PROCESS_WAIT_RECHECK_MS), asked: 0 });
  });
});

it('a process may declare a hold of 14 days, and not a millisecond more (K-77 Q3)', () => {
  const days14 = 14 * 24 * 60 * 60_000;
  expect(() => assertProcessDeclaration('proc', { holdMs: days14 })).not.toThrow();
  expect(() => assertProcessDeclaration('proc', { holdMs: days14 + 1 })).toThrow(`at most ${days14}`);
});
