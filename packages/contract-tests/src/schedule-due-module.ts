/**
 * The fixture behind `scheduleDueByEventContractSuite` (#3540): a module whose one schedule is
 * declared `due: 'event'`, the way an engine's date-triggered rule is.
 *
 * - `due/add` writes a reminder and makes `due/fire` due by its date (`ctx.scheduleDue`), in the
 *   same transaction — the operation that creates the work says when it is due.
 * - `due/fire` is the schedule: it fires every reminder whose date has come, counting each fire, and
 *   makes itself due again for the earliest it left, since every run clears the date first.
 * - `due/fires` reads how often a reminder fired, which is how the suite tells one run from two.
 */
import {
  moduleManifest,
  type PermissionKey,
} from '@substrat-run/contracts';
import { assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const DUE_MODULE_ID = '@test/due';
export const DUE_SCHEDULE = 'due/fire';
/** The schedule's cadence: what it runs on before it has run under the form, and a failure's wait. */
export const DUE_CADENCE_MINUTES = 60;

export const dueModManifest = moduleManifest.parse({
  id: DUE_MODULE_ID,
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'due:write', description: 'add a reminder' },
    { key: 'due:read', description: 'read a reminder' },
    { key: 'due:fire', description: 'fire the reminders that are due' },
  ],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'due',
  schedules: [{ operation: DUE_SCHEDULE, cadence: { everyMinutes: DUE_CADENCE_MINUTES }, permissions: ['due:fire'], due: 'event' }],
});

const P = (key: string) => key as PermissionKey;

export const dueMod: ModuleRegistration = {
  manifest: dueModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: `CREATE TABLE due_reminders (id TEXT PRIMARY KEY, at TEXT NOT NULL, fired_at TEXT, fires INTEGER NOT NULL DEFAULT 0)`,
    },
  ],
  ...testOperations({
    'due/add': (async (ctx, i: { id: string; at: string }) => {
      assertAllowed(await ctx.check(P('due:write')));
      ctx.sql.exec('INSERT INTO due_reminders (id, at) VALUES (?, ?)', [i.id, i.at]);
      ctx.scheduleDue?.(DUE_SCHEDULE, i.at as Parameters<NonNullable<typeof ctx.scheduleDue>>[1]);
      return { ok: true };
    }) as OperationHandler<never, unknown>,
    [DUE_SCHEDULE]: (async (ctx) => {
      assertAllowed(await ctx.check(P('due:fire')));
      const now = ctx.now();
      const { changes } = ctx.sql.exec(
        'UPDATE due_reminders SET fired_at = ?, fires = fires + 1 WHERE fired_at IS NULL AND at <= ?',
        [now, now],
      );
      const [next] = ctx.sql.query<{ at: string | null }>('SELECT MIN(at) AS at FROM due_reminders WHERE fired_at IS NULL');
      if (next?.at) ctx.scheduleDue?.(DUE_SCHEDULE, next.at as Parameters<NonNullable<typeof ctx.scheduleDue>>[1]);
      return { fired: changes };
    }) as OperationHandler<never, unknown>,
    'due/fires': (async (ctx, i: { id: string }) => {
      assertAllowed(await ctx.check(P('due:read')));
      const [row] = ctx.sql.query<{ fires: number }>('SELECT fires FROM due_reminders WHERE id = ?', [i.id]);
      return { fires: row?.fires ?? null };
    }) as OperationHandler<never, unknown>,
  }),
};
