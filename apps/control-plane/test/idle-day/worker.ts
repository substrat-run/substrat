/**
 * The idle day's world (`idle-day.test.ts`): the control plane as it ships, and one pushed app beside
 * it — the real `/internal` surface, a scope class and the sweeper the platform supplies, each with the
 * bindings an upload gives a script. The app is deliberately small: one table, one daily schedule and one
 * schedule due by event, and nobody ever uses it.
 */
import { Hono } from 'hono';
import { defineScopeDO, defineScopeSweeperDO, CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import {
  moduleManifest,
  PLATFORM_SWEEPER_BINDING,
  PLATFORM_SWEEPER_VAR,
  SCOPE_PROMPTS_BINDING,
  type PermissionKey,
  type RoleDefinition,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  CADENCE_DUE_BINDING,
  CADENCE_DUE_BY_ALARM,
  PURGE_DUE_BINDING,
  PURGE_DUE_BY_EVENT,
  undeclaredOperations,
  type ModuleRegistration,
  type OperationHandler,
} from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import sweeperSource from '../../../../tools/platform-entry-emit.mts?raw';
import * as controlPlane from '../../src/worker.js';

export * from '../../src/worker.js';
export { default } from '../../src/worker.js';

export const IDLE_APP = 'acme/idle';

/** The supplied sweeper's interval and option names, read from its emitter. Nothing else of that emitter is followed. */
export const suppliedSweeper = (() => {
  const call = /`export const \$\{SWEEPER_CLASS\} = defineScopeSweeperDO\(\{`,([\s\S]*?)host\(env\)/.exec(sweeperSource);
  const interval = /const SWEEPER_INTERVAL_MS = ([\d_]+);/.exec(sweeperSource);
  if (!call || !interval) throw new Error('idle day: tools/platform-entry-emit.mts no longer reads as this suite expects');
  return {
    intervalMs: Number(interval[1]!.replaceAll('_', '')),
    options: [...call[1]!.matchAll(/`\s+(\w+)(?=[:(])/g)].map((m) => m[1]!),
  };
})();

const manifest = moduleManifest.parse({
  id: '@test/idle',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'idle:read', description: 'read an item' },
    { key: 'idle:run', description: 'run the schedules' },
  ],
  events: { emits: [], consumes: [] },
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
    world.call(`app schedule ${name}`);
    assertAllowed(await ctx.check('idle:run' as PermissionKey));
    ctx.sql.query('SELECT id FROM idle_items WHERE expires_at <= ? LIMIT 1', [ctx.now()]);
  }) as OperationHandler<never, unknown>;

const idleModule: ModuleRegistration = {
  manifest,
  migrations: [
    {
      version: '0001-init',
      sql: `CREATE TABLE idle_items (id TEXT PRIMARY KEY, expires_at TEXT);
            CREATE INDEX idle_items_expiry ON idle_items (expires_at);`,
    },
  ],
  ...undeclaredOperations('a test fixture: an app nobody uses', { 'idle/daily': nothingDue('idle/daily'), 'idle/expire': nothingDue('idle/expire') }),
};

const roles: RoleDefinition[] = [{ key: 'admin', permissions: ['idle:read' as PermissionKey], source: 'vertical' }];

/** What the app's script and the platform it prompts report to the suite that is counting. */
export const world = {
  call: (_name: string): void => {},
  /** Work a script or an entry point started and did not await. The suite settles it before going on. */
  pending: [] as Promise<unknown>[],
};

export function track<T>(work: Promise<T>): Promise<T> {
  world.pending.push(work.catch(() => undefined));
  return work;
}

export interface AppEnv {
  SCOPE: DurableObjectNamespace;
  SWEEPER: DurableObjectNamespace;
  PLATFORM_SECRET: string;
  [binding: string]: unknown;
}

/** The bindings an upload adds to a pushed script, over this isolate's namespaces. */
export function appEnvOf(env: Record<string, unknown>): AppEnv {
  return {
    SCOPE: env.APP_SCOPE as DurableObjectNamespace,
    [PLATFORM_SWEEPER_BINDING]: env.APP_SWEEPER as DurableObjectNamespace,
    [PLATFORM_SWEEPER_VAR]: PLATFORM_SWEEPER_BINDING,
    PLATFORM_SECRET: env.PLATFORM_SECRET as string,
    SUBSTRAT_VERSION_ID: env.APP_VERSION_ID,
    [PURGE_DUE_BINDING]: PURGE_DUE_BY_EVENT,
    [CADENCE_DUE_BINDING]: CADENCE_DUE_BY_ALARM,
    // The door a script asks for its own drain through: the control plane's, with the app pinned.
    [SCOPE_PROMPTS_BINDING]: {
      fetch: (url: string, init: RequestInit) => {
        world.call('app to platform: drain prompt');
        const door = new controlPlane.ScopePrompts({ props: { app: IDLE_APP } } as unknown as ExecutionContext, env as never);
        return track(door.fetch(new Request(url, init)));
      },
    },
  } as AppEnv;
}

export function hostFor(env: AppEnv): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope: env.SCOPE });
  host.registerModule(idleModule);
  return host;
}

export const app = new Hono<{ Bindings: AppEnv }>();
mountPlatformSurface(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor, roles, ownerRoleKey: 'admin' });

const ScopeBase = defineScopeDO([idleModule], {});
export class IdleScopeDO extends ScopeBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, appEnvOf(env) as never);
  }
}

const SweeperBase = defineScopeSweeperDO<AppEnv>({
  intervalMs: suppliedSweeper.intervalMs,
  scriptPulse: () => true,
  sleepToNet: true,
  versionId: (env) => (env.SUBSTRAT_VERSION_ID as string | undefined) ?? null,
  host: hostFor,
});
export class IdleSweeperDO extends SweeperBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, appEnvOf(env));
  }
}
