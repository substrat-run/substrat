/**
 * The fixture behind `containerPassContractSuite` (D-85, #3752): a module that declares one job placed
 * in a container, and an attachment target its passes read from and write to.
 *
 * - `cp-encode` — started by `cp:start`, payload `{ episodeId, sourceId, failOnce?, failAlways?, hold? }`. Its passes hold
 *   `cp:file` as `system:<module>` (`permissions`), the target's read and write key, which is all a pass
 *   may touch. Nobody grants the module that key by hand: provisioning seats it, as a schedule's.
 * - `cp-episode` — the attachment target, read and written with `cp:file`.
 *
 * `cp/start` starts or joins a run; `cp/ended` reads back the `job.run-ended` events its consumer
 * recorded, with each run's result; `cp/passes-ended` the `job.pass-ended` events (K-70), in order. Inert for every other suite: nothing else invokes a `cp/*`
 * operation, starts its job or holds its keys.
 */
import { z } from 'zod';
import { JOB_PASS_ENDED, JOB_RUN_ENDED, jobPassEndedPayload, jobRunEndedPayload, moduleManifest, type PermissionKey } from '@substrat-run/contracts';
import type { ConsumerHandler, ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const CONTAINER_PASS_MODULE_ID = '@test/container-pass';
export const CP_START = 'cp:start' as PermissionKey;
export const CP_FILE = 'cp:file' as PermissionKey;
export const CP_JOB = 'cp-encode';
export const CP_ENTITY = 'cp-episode';

export const containerPassMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: CONTAINER_PASS_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: CP_START, description: 'start an encode' },
      { key: CP_FILE, description: 'read and write an episode file' },
    ],
    events: {
      emits: [],
      consumes: [
        { type: JOB_RUN_ENDED, schemaVersion: 1 },
        { type: JOB_PASS_ENDED, schemaVersion: 1 },
      ],
    },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [{ entityType: CP_ENTITY, readPermission: CP_FILE, writePermission: CP_FILE }],
    entitlementKey: 'container-pass',
  }),
  jobs: {
    [CP_JOB]: {
      version: 1,
      start: { permission: CP_START },
      payload: z.object({ episodeId: z.string(), sourceId: z.string(), failOnce: z.boolean().optional(), failAlways: z.boolean().optional(), hold: z.boolean().optional() }),
      permissions: [CP_FILE],
    },
  },
  migrations: [
    {
      version: '0001-ended',
      sql: 'CREATE TABLE cp_ended (run_id TEXT PRIMARY KEY, status TEXT NOT NULL, result TEXT, last_error TEXT)',
    },
    { version: '0002-passes', sql: 'CREATE TABLE cp_passes (pass_id TEXT PRIMARY KEY, payload TEXT NOT NULL)' },
  ],
  ...testOperations({
    'cp/start': (async (ctx, input: { instance?: string; payload?: unknown }) =>
      ctx.jobs.start(CP_JOB, { instance: input.instance, payload: input.payload })) as OperationHandler<never, unknown>,
    'cp/ended': ((ctx) => ctx.sql.query('SELECT run_id, status, result, last_error FROM cp_ended ORDER BY run_id')) as OperationHandler<
      never,
      unknown
    >,
    'cp/passes-ended': ((ctx) =>
      ctx.sql.query<{ payload: string }>('SELECT payload FROM cp_passes ORDER BY pass_id').map((r) => JSON.parse(r.payload) as unknown)) as OperationHandler<
      never,
      unknown
    >,
  }),
  consumers: {
    [JOB_RUN_ENDED]: ((ctx, event) => {
      const ended = jobRunEndedPayload.parse(event.payload);
      if (ended.module !== CONTAINER_PASS_MODULE_ID) return;
      ctx.sql.exec('INSERT INTO cp_ended (run_id, status, result, last_error) VALUES (?, ?, ?, ?)', [
        ended.runId,
        ended.status,
        ended.result === undefined ? null : JSON.stringify(ended.result),
        ended.lastError,
      ]);
    }) as ConsumerHandler,
    [JOB_PASS_ENDED]: ((ctx, event) => {
      const ended = jobPassEndedPayload.parse(event.payload);
      if (ended.module !== CONTAINER_PASS_MODULE_ID) return;
      ctx.sql.exec('INSERT INTO cp_passes (pass_id, payload) VALUES (?, ?)', [ended.passId, JSON.stringify(ended)]);
    }) as ConsumerHandler,
  },
};
