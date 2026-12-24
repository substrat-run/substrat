import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { z } from '@substrat-run/contracts';
import {
  assertWaitsNameProcesses,
  createJobVerbs,
  declaredJobsOf,
  JOB_STEP_RECORDS_MAX,
  JOB_STEP_RECORDS_OMITTED,
  jobRunEndedOutbox,
  jobRunLedgerOutbox,
  JOB_THEN_JOINED,
  startThenRun,
  type JobDeclarations,
  type JobLedgerRow,
} from '../src/job-start.js';
import { JOB_RUN_DDL, type JobRunRow } from '../src/job-run.js';
import type { ScopedSql } from '../src/scope-host.js';
import { operationsFor } from '../src/module-operations.js';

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
    // #3822: a `then` names a job of its own module that is not a process, and no chain comes back round.
    ['a then naming no job of its module', [mod('@a/one', { encode: { ...job(), then: 'upload' } }), mod('@a/two', { upload: job() })], /then 'upload', which it does not declare/],
    ['a then naming a process', [mod('@a/one', { encode: { ...job(), then: 'review' }, review: { ...job(), process: { holdMs: 1000 } } })], /a process runs as the person/],
    ['a then from a process', [mod('@a/one', { review: { ...job(), process: { holdMs: 1000 }, then: 'encode' }, encode: job() })], /a process runs as the person/],
    ['a chain that comes back round', [mod('@a/one', { encode: { ...job(), then: 'upload' }, upload: { ...job(), then: 'encode' } })], /comes back to 'encode'/],
  ])('refuses %s', (_, modules, message) => {
    expect(() => declaredJobsOf(modules)).toThrow(message);
  });

  it('keys each declared job by name with the module that declared it', () => {
    const jobs = declaredJobsOf([mod('@a/one', { encode: job({ version: 3 }) }), { manifest: { id: '@a/two', permissions: [] } }]);
    expect([...jobs.values()].map((j) => [j.name, j.moduleId, j.declaration.version])).toEqual([['encode', '@a/one', 3]]);
  });
});

describe('assertWaitsNameProcesses (D-90)', () => {
  const bound = (declaration: Record<string, object>) =>
    operationsFor(declaration)(Object.fromEntries(Object.keys(declaration).map((k) => [k, async () => ({})])) as never).operations;
  const waits = (job: string) => ({ summary: 's', permission: 'a:start', input: z.object({}), output: z.object({}), waits: { job } });
  const jobs = { encode: job(), review: { ...job(), process: { holdMs: 1000 } } };

  it.each([
    ['a job the module does not declare', 'missing'],
    ['a job that is not a process', 'encode'],
  ])('refuses a wait on %s', (_, name) => {
    expect(() => assertWaitsNameProcesses('@a/one', bound({ 'a/go': waits(name) }), jobs)).toThrow(/does not declare as a process/);
  });

  it('admits a wait on a process the module declares', () => {
    expect(() => assertWaitsNameProcesses('@a/one', bound({ 'a/go': waits('review') }), jobs)).not.toThrow();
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

describe('ctx.jobs.start by another app (process.ts rule 12)', () => {
  const app = { kind: 'vertical', id: 'acme/caller', scope: '01KBZ00000000000000000SC02' };
  const verbs = (subject: object, queued?: boolean) =>
    createJobVerbs({
      sql: { exec: vi.fn(), query: () => [] } as never,
      jobs: declaredJobsOf([
        { manifest: { id: '@a/one', permissions: [{ key: 'a:start' }] }, jobs: { encode: job(), review: { ...job(), process: { holdMs: 1000 } } } },
      ]),
      check: async () => ({ allowed: true }) as never,
      now: '2026-12-02T00:00:00.000Z' as never,
      mintId: () => 'run-1',
      assertWrites: () => {},
      subject: subject as never,
      minted: [],
      ...(queued === undefined ? {} : { queued }),
    });

  // The admitted start is held on both adapters, through the peer door (`processContractSuite`).
  it.each([
    ['a person question, even queued', { ...app, asks: 'person' }, true, 'review', 'job_start_asks_person'],
    ['a synchronous call', app, undefined, 'review', 'process_start_not_queued'],
    ['a job that is no process, even queued', app, true, 'encode', 'job_start_not_principal'],
  ])('refuses %s', async (_, subject, queued, name, reason) => {
    await expect(verbs(subject, queued).start(name)).rejects.toMatchObject({ code: 'forbidden', extensions: { reason } });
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

  // §6 row 30: the ledger's records ride out beside the end, for a process only, and bounded.
  const starter = '01KBZ0000000000000000STRT1';
  const approver = '01KBZ0000000000000000APPR1';
  const row = (step: string, over: Partial<JobLedgerRow> = {}): JobLedgerRow => ({
    step, result: null, completed: 1, attempts: 1, last_error: null, recorded_at: 'a', total: 1, ...over,
  });
  const payloads = (written: { params: unknown[] }[]) =>
    written.map((st) => JSON.parse(st.params.at(-1) as string) as { step: string; kind: string; outcome?: string; count?: number });

  it('carries out only the acts a process ledger records, and nothing for a run that is not one', () => {
    const ledger = [
      row(':approval:sign', { result: JSON.stringify({ by: approver, approved: true, at: 'a' }), total: 3 }),
      row(':approval:other', { result: '{"_substratRedacted":{}}', total: 3 }),
      row('send', { completed: 0, last_error: ':abandoned', total: 3 }),
      // A deferral before the call left this placeholder: the step never ran, so it is no act.
      row('later', { completed: 0, attempts: 0, last_error: null, total: 3 }),
    ];
    const written = jobRunLedgerOutbox(run({ started_by: starter, trace_id: 'a'.repeat(32) }), ledger, stamp);
    expect(payloads(written)).toMatchObject([
      { step: ':approval:sign', kind: 'approval' },
      { step: 'send', kind: 'step', outcome: 'abandoned' },
    ]);
    expect(written.every((st) => st.sql.includes('trace_id') && st.params.includes('a'.repeat(32)))).toBe(true);
    expect(jobRunLedgerOutbox(run({}), ledger, stamp)).toEqual([]);
    expect(jobRunLedgerOutbox(run({ started_by: starter, status: 'running', ended_at: null }), ledger, stamp)).toEqual([]);
  });

  it('writes at most JOB_STEP_RECORDS_MAX records for one end, and counts the rest in one that names nobody', () => {
    const ledger = Array.from({ length: JOB_STEP_RECORDS_MAX + 5 }, (_, i) => row(`s${String(i).padStart(3, '0')}`, { total: 100 }));
    const written = jobRunLedgerOutbox(run({ started_by: starter }), ledger, stamp);
    expect(written).toHaveLength(JOB_STEP_RECORDS_MAX + 1);
    expect(payloads(written).at(-1)).toMatchObject({ kind: 'omitted', step: JOB_STEP_RECORDS_OMITTED, count: 100 - JOB_STEP_RECORDS_MAX });
    expect(written.at(-1)!.params).toContain('none');
  });
});

describe('startThenRun (#3822)', () => {
  it('joins a live run of the next job, says the result was dropped, and leaves that run its payload', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(JOB_RUN_DDL);
    const sql = {
      query: (q: string, p: unknown[] = []) => db.prepare(q).all(...(p as never[])),
      exec: (q: string, p: unknown[] = []) => ({ changes: Number(db.prepare(q).run(...(p as never[])).changes) }),
    } as unknown as ScopedSql;
    const at = '2026-12-24T10:00:00.000Z';
    db.prepare(
      `INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, status, started_at, updated_at)
       VALUES ('live', '@a/one', 'transcode', 'ep-1', '{"path":"old"}', 'running', ?, ?)`,
    ).run(at, at);
    const jobs = declaredJobsOf([
      mod('@a/one', {
        download: { ...job(), then: 'transcode' },
        transcode: { ...job(), payload: z.object({ path: z.string() }) },
      }),
    ]);
    const ended = { id: 'dl', module_id: '@a/one', job: 'download', instance: 'ep-1', status: 'done', cursor: '{"path":"new"}' } as JobRunRow;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(startThenRun(sql, ended, jobs, () => 'minted', at)).toEqual({ kind: 'joined', runId: 'live', job: 'transcode', instance: 'ep-1' });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({
        event: JOB_THEN_JOINED,
        message: expect.stringMatching(/^the result of 'download' run dl was not passed on/),
        endedRun: 'dl',
        liveRun: 'live',
      });
    } finally {
      warn.mockRestore();
    }
    expect(db.prepare('SELECT id, payload FROM _substrat_job_runs ORDER BY id').all()).toEqual([
      { id: 'live', payload: '{"path":"old"}' },
    ]);
  });
});
