/**
 * The fixture behind `jobStartContractSuite` (D-85, #3752): a module that declares two jobs and starts
 * them from an operation with `ctx.jobs.start`.
 *
 * - `js-encode` — version 2, started by `js:start`, payload `{ episodeId }`. The suite registers a
 *   handler for it.
 * - `js-orphan` — declared, started by the same key, and given no handler anywhere: the drive fails
 *   its run on the record (`JOB_NOT_PLACED_NOTE`) rather than leaving it due forever.
 *
 * - `js-download` — declares `then: 'js-transcode'` (#3822): a run that ends `done` starts a
 *   `js-transcode` run for the same instance, with its result as that run's payload. The suite's handler
 *   ends it with `{ path }`, or with a number for `path` when its payload says `bad`.
 * - `js-transcode` — payload `{ path }`, the next job of the chain.
 * - `js-fetch` — declares `then: 'js-broken'`, ending with `{ path: mode }` from its payload.
 * - `js-broken` — a payload schema that throws on `path: 'throw'` (a transform) and returns a promise
 *   on `path: 'async'` (a refine), so its parse throws inside the end's transaction.
 *
 * `js/start` starts or joins one, and with `fail` throws after the start, so the run must roll back
 * with it. Inert for every other suite: nothing else invokes a `js/*` operation or starts these jobs.
 *
 * It consumes `job.run-ended` (D-85) as an app would: an ordinary consumer, which records each of its
 * own runs' ends in `js_ended`, and `js/ended` reads them back.
 */
import { z } from 'zod';
import { JOB_RUN_ENDED, jobRunEndedPayload, moduleManifest, type PermissionKey } from '@substrat-run/contracts';
import type { ConsumerHandler, ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const JOB_START_MODULE_ID = '@test/job-start';
export const JOB_START_KEY = 'js:start' as PermissionKey;

export const jobStartMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: JOB_START_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: JOB_START_KEY, description: 'start a job run' }],
    events: { emits: [], consumes: [{ type: JOB_RUN_ENDED, schemaVersion: 1 }] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'job-start',
  }),
  jobs: {
    'js-encode': { version: 2, start: { permission: JOB_START_KEY }, payload: z.object({ episodeId: z.string() }) },
    'js-orphan': { version: 1, start: { permission: JOB_START_KEY }, payload: z.object({}) },
    'js-download': {
      version: 1,
      start: { permission: JOB_START_KEY },
      payload: z.object({ episodeId: z.string(), bad: z.boolean().optional() }),
      then: 'js-transcode',
    },
    'js-transcode': { version: 3, start: { permission: JOB_START_KEY }, payload: z.object({ path: z.string() }) },
    'js-fetch': { version: 1, start: { permission: JOB_START_KEY }, payload: z.object({ mode: z.string() }), then: 'js-broken' },
    'js-broken': {
      version: 1,
      start: { permission: JOB_START_KEY },
      payload: z
        .object({ path: z.string() })
        .refine((v) => (v.path === 'async' ? (Promise.resolve(true) as unknown as boolean) : true))
        .transform((v) => {
          if (v.path === 'throw') throw new Error('the transform threw');
          return v;
        }),
    },
  },
  migrations: [
    {
      version: '0001-ended',
      sql: 'CREATE TABLE js_ended (run_id TEXT PRIMARY KEY, job TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, last_error TEXT)',
    },
  ],
  ...testOperations({
    'js/start': (async (ctx, input: { job: string; instance?: string; payload?: unknown; fail?: boolean }) => {
      const started = await ctx.jobs.start(input.job, { instance: input.instance, payload: input.payload });
      if (input.fail) throw new Error('the operation failed after its start');
      return started;
    }) as OperationHandler<never, unknown>,
    'js/ended': ((ctx) =>
      ctx.sql.query('SELECT run_id, job, status, version, last_error FROM js_ended ORDER BY job')) as OperationHandler<never, unknown>,
  }),
  consumers: {
    [JOB_RUN_ENDED]: ((ctx, event) => {
      const ended = jobRunEndedPayload.parse(event.payload);
      if (ended.module !== JOB_START_MODULE_ID) return;
      ctx.sql.exec('INSERT INTO js_ended (run_id, job, status, version, last_error) VALUES (?, ?, ?, ?, ?)', [
        ended.runId,
        ended.job,
        ended.status,
        ended.definitionVersion,
        ended.lastError,
      ]);
    }) as ConsumerHandler,
  },
};
