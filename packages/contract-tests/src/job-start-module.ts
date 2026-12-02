/**
 * The fixture behind `jobStartContractSuite` (D-85, #3752): a module that declares two jobs and starts
 * them from an operation with `ctx.jobs.start`.
 *
 * - `js-encode` — version 2, started by `js:start`, payload `{ episodeId }`. The suite registers a
 *   handler for it.
 * - `js-orphan` — declared, started by the same key, and given no handler anywhere: the drive fails
 *   its run on the record (`JOB_NOT_PLACED_NOTE`) rather than leaving it due forever.
 *
 * `js/start` starts or joins one, and with `fail` throws after the start, so the run must roll back
 * with it. Inert for every other suite: nothing else invokes a `js/*` operation or starts these jobs.
 */
import { z } from 'zod';
import { moduleManifest, type PermissionKey } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const JOB_START_MODULE_ID = '@test/job-start';
export const JOB_START_KEY = 'js:start' as PermissionKey;

export const jobStartMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: JOB_START_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: JOB_START_KEY, description: 'start a job run' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'job-start',
  }),
  jobs: {
    'js-encode': { version: 2, start: { permission: JOB_START_KEY }, payload: z.object({ episodeId: z.string() }) },
    'js-orphan': { version: 1, start: { permission: JOB_START_KEY }, payload: z.object({}) },
  },
  ...testOperations({
    'js/start': (async (ctx, input: { job: string; instance?: string; payload?: unknown; fail?: boolean }) => {
      const started = await ctx.jobs.start(input.job, { instance: input.instance, payload: input.payload });
      if (input.fail) throw new Error('the operation failed after its start');
      return started;
    }) as OperationHandler<never, unknown>,
  }),
};
