/**
 * K-69: the first-due suite's app (`first-due.test.ts`): an hourly tick that emits `sched.ticked`, with a
 * freshness expectation on it, the shape of contract-tests' `scheduleMod` that the object form's suite
 * runs, beside its `due: 'event'` module. Its own file because the facet's code is bundled from it: the
 * contract-tests file that holds `scheduleMod` draws ids at module scope, which a Worker refuses while it
 * starts.
 */
import { moduleManifest, type PermissionKey } from '@substrat-run/contracts';
import { assertAllowed, undeclaredOperations, type ModuleRegistration } from '@substrat-run/kernel';
import { dueMod } from '../../../contract-tests/dist/schedule-due-module.js';

export const FIRST_DUE_TICK = 'sched/tick';

export const firstDueSchedMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@fixture/first-due-sched',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'sched:tick', description: 'run the scheduled tick' }],
    events: { emits: [{ type: 'sched.ticked', schemaVersion: 1 }], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'sched',
    schedules: [
      { operation: FIRST_DUE_TICK, cadence: { everyMinutes: 60 }, permissions: ['sched:tick'] },
      { operation: 'freshness:sched.ticked', cadence: { everyMinutes: 60 }, permissions: ['sched:tick'] },
    ],
    freshness: [{ eventType: 'sched.ticked', within: { hours: 1 } }],
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE sched_ticks (n INTEGER NOT NULL)' }],
  ...undeclaredOperations('a fixture: the first-due suite drives these through the system door only', {
    [FIRST_DUE_TICK]: async (ctx) => {
      assertAllowed(await ctx.check('sched:tick' as PermissionKey));
      ctx.sql.exec('INSERT INTO sched_ticks (n) VALUES (1)');
      ctx.emit({ type: 'sched.ticked', schemaVersion: 1, entity: { entityType: 'sched-thing', entityId: 'tick' }, piiClass: 'none', payload: {} });
    },
    'freshness:sched.ticked': async (ctx) => {
      assertAllowed(await ctx.check('sched:tick' as PermissionKey));
    },
  }),
};

export const FIRST_DUE_MODULES = [firstDueSchedMod, dueMod];
