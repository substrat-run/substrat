import { describe, expect, it, vi } from 'vitest';
import { z } from '@substrat-run/contracts';
import { createJobVerbs, declaredJobsOf, jobRunEndedOutbox, jobRunLedgerOutbox, type JobDeclarations } from '../src/job-start.js';
import type { JobRunRow } from '../src/job-run.js';

/**
 * What a host refuses to register (D-85): each would make a `ctx.jobs.start` ambiguous or unanswerable.
 * The start itself, its check, its coalescing and its rollback are held on both adapters by
 * `jobStartContractSuite`.
 */
const job = (over: Partial<{ version: number; permission: string }> = {}) => ({
  version: over.version ?? 1,
  start: { permission: (over.permission ?? 'a:start') as never },
  payload: z.object({}),
});
const mod = (id: string, jobs: JobDeclarations) => ({ manifest: { id, permissions: [{ key: 'a:start' }] }, jobs });

describe('declaredJobsOf', () => {
  it.each([
    ['a name that is not a slug', [mod('@a/one', { Encode: job() })], /lowercase slug/],
    ['a name two modules declare', [mod('@a/one', { encode: job() }), mod('@a/two', { encode: job() })], /already declares/],
    ['a version that is not a positive integer', [mod('@a/one', { encode: job({ version: 0 }) })], /positive integer/],
    ['a start key the manifest does not declare', [mod('@a/one', { encode: job({ permission: 'a:other' }) })], /does not declare/],
  ])('refuses %s', (_, modules, message) => {
    expect(() => declaredJobsOf(modules)).toThrow(message);
  });

  it('keys each declared job by name with the module that declared it', () => {
    const jobs = declaredJobsOf([mod('@a/one', { encode: job({ version: 3 }) }), { manifest: { id: '@a/two', permissions: [] } }]);
    expect([...jobs.values()].map((j) => [j.name, j.moduleId, j.declaration.version])).toEqual([['encode', '@a/one', 3]]);
  });
});

describe('ctx.jobs.start', () => {
  it('refuses a payload carrying a secret this operation minted, writing nothing (#1672)', async () => {
    const exec = vi.fn();
    const verbs = createJobVerbs({
      sql: { exec, query: () => [] } as never,
      jobs: declaredJobsOf([{ manifest: { id: '@a/one', permissions: [{ key: 'a:start' }] }, jobs: { encode: { ...job(), payload: z.object({ token: z.string() }) } } }]),
      check: async () => ({ allowed: true }) as never,
      now: '2026-12-02T00:00:00.000Z' as never,
      mintId: () => 'run-1',
      assertWrites: () => {},
      subject: { kind: 'principal', id: 'p-1' } as never,
      minted: ['sekret-value'],
    });
    await expect(verbs.start('encode', { payload: { token: 'xx-sekret-value-xx' } })).rejects.toMatchObject({
      code: 'forbidden',
      extensions: { reason: 'capability_secret' },
    });
    expect(exec).not.toHaveBeenCalled();
  });
});

describe('jobRunEndedOutbox (D-85)', () => {
  const stamp = {
    tenantId: '01KBZ00000000000000000TEN1' as never,
    scopeId: '01KBZ00000000000000000SC01' as never,
    now: '2026-12-02T10:00:00.000Z',
    mintEventId: () => '01KBZ0000000000000000000AA',
    version: 'v-1',
  };
  const run = (over: Partial<JobRunRow>): JobRunRow => ({
    id: 'run-1',
    module_id: '@a/one',
    job: 'encode',
    instance: 'ep-1',
    payload: '{"episodeId":"ep-1"}',
    status: 'failed',
    cursor: null,
    counters: '{"chunks":3,"note":"x"}',
    attempts: 2,
    last_error: 'ffmpeg exited 1',
    started_at: '2026-12-02T09:00:00.000Z',
    updated_at: '2026-12-02T10:00:00.000Z',
    next_attempt_at: null,
    ended_at: '2026-12-02T10:00:00.000Z',
    definition_version: 2,
    ...over,
  });

  it('writes nothing for a run still running, or one no module declared', () => {
    expect(jobRunEndedOutbox(run({ status: 'running', ended_at: null }), stamp)).toBeNull();
    expect(jobRunEndedOutbox(run({ definition_version: null }), stamp)).toBeNull();
  });

  it("announces the run's outcome, never its start payload", () => {
    const st = jobRunEndedOutbox(run({}), stamp)!;
    expect(st.params.slice(1, 3)).toEqual(['job.run-ended', 1]);
    expect(st.params).toContain('job-run');
    expect(JSON.parse(st.params.at(-1) as string)).toEqual({
      runId: 'run-1',
      module: '@a/one',
      job: 'encode',
      instance: 'ep-1',
      status: 'failed',
      definitionVersion: 2,
      counters: { chunks: 3 },
      lastError: 'ffmpeg exited 1',
      startedAt: '2026-12-02T09:00:00.000Z',
      endedAt: '2026-12-02T10:00:00.000Z',
    });
  });

  // §6 row 30: the ledger's records ride out beside the end, for a process only.
  it('carries out only the acts a process ledger records, and nothing for a run that is not one', () => {
    const starter = '01KBZ0000000000000000STRT1';
    const approver = '01KBZ0000000000000000APPR1';
    const ledger = [
      { step: ':compensations', result: '[]', attempts: 0, last_error: null, recorded_at: 'a' },
      { step: ':approval:sign', result: JSON.stringify({ by: approver, approved: true, at: 'a' }), attempts: 0, last_error: null, recorded_at: 'b' },
      { step: ':approval:other', result: '{"_substratRedacted":{}}', attempts: 0, last_error: null, recorded_at: 'c' },
      { step: 'send', result: null, attempts: 1, last_error: ':abandoned', recorded_at: 'd' },
    ];
    const process = run({ started_by: starter, trace_id: 'a'.repeat(32) });
    const written = jobRunLedgerOutbox(process, ledger, stamp);
    expect(written.map((st) => JSON.parse(st.params.at(-1) as string) as { step: string; kind: string; outcome?: string })).toMatchObject([
      { step: ':approval:sign', kind: 'approval' },
      { step: 'send', kind: 'step', outcome: 'abandoned' },
    ]);
    expect(written.every((st) => st.sql.includes('trace_id') && st.params.includes('a'.repeat(32)))).toBe(true);
    expect(jobRunLedgerOutbox(run({}), ledger, stamp)).toEqual([]);
    expect(jobRunLedgerOutbox(run({ started_by: starter, status: 'running', ended_at: null }), ledger, stamp)).toEqual([]);
  });
});
