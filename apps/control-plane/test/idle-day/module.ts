/**
 * The idle day's app (`idle-day.test.ts`, `facet-day.test.ts`): one table, one daily schedule, one schedule due by
 * event, and one write and one read for the hour somebody uses it. A file of its own because the facet's code
 * (`facet.ts`) is bundled from it, without the control plane `worker.ts` carries.
 */
import { moduleManifest, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { assertAllowed, ulid, undeclaredOperations, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';

/** Where a schedule that ran is told: the suite's own isolate for the object form, the facet's otherwise. */
export const report = { call: (_name: string): void => {} };

const manifest = moduleManifest.parse({
  id: '@test/idle',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'idle:read', description: 'read an item' },
    { key: 'idle:run', description: 'run the schedules' },
    { key: 'idle:write', description: 'add an item' },
  ],
  events: { emits: [{ type: 'idle.added', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'idle',
  schedules: [
    { operation: 'idle/daily', cadence: { everyMinutes: 1440 }, permissions: ['idle:run'] },
    { operation: 'idle/expire', cadence: { everyMinutes: 60 }, permissions: ['idle:run'], due: 'event' },
  ],
});

/** A schedule that finds nothing to do, as every schedule of an app nobody uses does. */
const nothingDue = (name: string) =>
  (async (ctx) => {
    report.call(`app schedule ${name}`);
    assertAllowed(await ctx.check('idle:run' as PermissionKey));
    ctx.sql.query('SELECT id FROM idle_items WHERE expires_at <= ? LIMIT 1', [ctx.now()]);
  }) as OperationHandler<never, unknown>;

/** One write: a row and the event that announces it. */
const add = (async (ctx) => {
  assertAllowed(await ctx.check('idle:write' as PermissionKey));
  const id = ulid();
  ctx.sql.exec('INSERT INTO idle_items (id, expires_at) VALUES (?, NULL)', [id]);
  ctx.emit({ type: 'idle.added', schemaVersion: 1, entity: { entityType: 'idle-item', entityId: id }, piiClass: 'none', payload: { id } });
  return { id };
}) as OperationHandler<never, unknown>;

/** One read: a page of the newest items. */
const list = (async (ctx) => {
  assertAllowed(await ctx.check('idle:read' as PermissionKey));
  return ctx.sql.query('SELECT id FROM idle_items ORDER BY id DESC LIMIT 20', []);
}) as OperationHandler<never, unknown>;

export const idleModule: ModuleRegistration = {
  manifest,
  migrations: [
    {
      version: '0001-init',
      sql: `CREATE TABLE idle_items (id TEXT PRIMARY KEY, expires_at TEXT);
            CREATE INDEX idle_items_expiry ON idle_items (expires_at);`,
    },
  ],
  ...undeclaredOperations('a test fixture: an app nobody uses', {
    'idle/daily': nothingDue('idle/daily'),
    'idle/expire': nothingDue('idle/expire'),
    'idle/add': add,
    'idle/list': list,
  }),
};

export const roles: RoleDefinition[] = [{ key: 'admin', permissions: ['idle:read' as PermissionKey, 'idle:write' as PermissionKey], source: 'vertical' }];
