import { describe, expect, it } from 'vitest';
import type { InvokeOptions, ScopeStub } from '../src/scope-host.js';
import { runDueJobRuns, type JobRunRow } from '../src/job-run.js';
import { memoryJobStore } from './job-store-memory.js';

/** D-92: what a run's steps write carries the trace of the call that started it, a plain job's included. */
const T0 = '2026-12-11T06:00:00.000Z';
const TRACE = 'a'.repeat(32);

const optionsOf = async (trace_id: string | null, given?: InvokeOptions) => {
  const row: JobRunRow = {
    id: 'A', module_id: '@test/jobs', job: 'job', instance: 'A', payload: '{}', subject_id: null, status: 'running',
    cursor: null, counters: '{}', attempts: 0, last_error: null, started_at: T0, updated_at: T0, next_attempt_at: null,
    ended_at: null, lease_owner: null, trace_id,
  };
  const seen: (InvokeOptions | undefined)[] = [];
  const stub = { invoke: async (_op: string, _input: unknown, options?: InvokeOptions) => void seen.push(options) } as unknown as ScopeStub;
  const report = await runDueJobRuns({
    store: memoryJobStore([row]).store,
    handlerFor: () => ({
      handler: async (pass) => {
        await pass.step('one', async () => void (await (await pass.scope()).invoke('x/write', {}, given)));
        return { done: true };
      },
    }),
    now: () => T0,
    openScope: async () => stub,
  });
  expect(report).toMatchObject({ completed: 1 });
  return seen;
};

describe('D-92: a step calls the scope under the trace its run was started by', () => {
  it.each([
    ['the run’s trace, beside the options the step gave', TRACE, { idempotencyKey: 'k' }, { idempotencyKey: 'k', traceId: TRACE }],
    ['a trace the step names itself', TRACE, { traceId: 'b'.repeat(32) }, { traceId: 'b'.repeat(32) }],
    ['nothing for a run no call traced', null, undefined, undefined],
  ])('carries %s', async (_name, trace, given, expected) => {
    expect(await optionsOf(trace, given)).toEqual([expected]);
  });
});
