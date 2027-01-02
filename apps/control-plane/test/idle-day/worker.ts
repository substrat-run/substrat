/**
 * The idle day's world (`idle-day.test.ts`): the control plane as it ships, and one pushed app beside
 * it — the real `/internal` surface, a scope class and the sweeper the platform supplies, each with the
 * bindings an upload gives a script. The app is deliberately small (`module.ts`).
 *
 * Its scope runs in the form `world.form` names: as one object, or as a facet behind the platform's
 * supervisor, in an app that runs both classes as an entry declaring `scopes: "new-supervised"` does.
 */
import { Hono } from 'hono';
import {
  CloudflareScopeHost,
  defineScopeDO,
  defineScopeSupervisorDO,
  defineScopeSweeperDO,
  scopeFacetCodeFrom,
} from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEPER_BINDING, PLATFORM_SWEEPER_VAR, SCOPE_PROMPTS_BINDING } from '@substrat-run/contracts';
import { CADENCE_DUE_BINDING, CADENCE_DUE_BY_ALARM, PURGE_DUE_BINDING, PURGE_DUE_BY_EVENT } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import sweeperSource from '../../../../tools/platform-entry-emit.mts?raw';
import * as controlPlane from '../../src/worker.js';
import type { FacetCounts } from './facet.js';
import { built } from './meter.js';
import { idleModule, report, roles } from './module.js';

export * from '../../src/worker.js';
// The two apps of `queued-calls.test.ts`, which no other suite here installs.
export { QueueBrokerDO, QueueCallerDO, QueueTargetDO } from './queued-calls-world.js';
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

/**
 * How the app's scopes run. `object`: the one class every deployed app has. `facet`: both classes, and a new
 * scope starts in the facet. `both`: both classes, and a new scope starts as an object, which is what a move
 * starts from.
 */
export type ScopeForm = 'object' | 'facet' | 'both';

/** What the app's script and the platform it prompts report to the suite that is counting. */
export const world = {
  form: 'object' as ScopeForm,
  /** The supervisor's namespace as the app's script holds it. A new one is a script isolate that just started. */
  supervised: (env: Record<string, unknown>) => env.APP_SCOPE_SUPERVISED as DurableObjectNamespace,
  /** A call the supervisor made into its facet, and what the facet did during it. */
  facet: (_supervisor: DurableObjectId, _counts: FacetCounts): void => {},
  call: (_name: string): void => {},
  /** Work a script or an entry point started and did not await. The suite settles it before going on. */
  pending: [] as Promise<unknown>[],
};

report.call = (name) => world.call(name);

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
    ...(world.form === 'object' ? {} : { SCOPE_SUPERVISED: world.supervised(env) }),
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
  const supervisedScope = env.SCOPE_SUPERVISED as DurableObjectNamespace | undefined;
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    ...(supervisedScope ? { supervisedScope } : {}),
    ...(world.form === 'facet' ? { newScopes: 'supervised' as const } : {}),
  });
  host.registerModule(idleModule);
  return host;
}

export const app = new Hono<{ Bindings: AppEnv }>();
mountPlatformSurface(app, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor, roles, ownerRoleKey: 'admin' });

const ScopeBase = defineScopeDO([idleModule], {});
export class IdleScopeDO extends ScopeBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, appEnvOf(env) as never);
    built.add(ctx);
  }
}

type FacetStub = Record<string, (...args: unknown[]) => Promise<unknown>>;
interface Facets {
  get(name: string, start: () => unknown): FacetStub;
  abort(name: string, reason: unknown): void;
}

/**
 * The platform's supervisor as a generated entry exports it. The facet runs in an isolate of its own, which has
 * the real clock and a storage this isolate's meter never sees: so each call into it goes through the facet's
 * `idleDayCall` (`facet.ts`), which takes the simulated time and hands back what the facet did.
 */
const SupervisedBase = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: IDLE_APP });
export class IdleSupervisedScopeDO extends SupervisedBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    const real = (ctx as unknown as { facets: Facets }).facets;
    const facets: Facets = {
      abort: (name, reason) => real.abort(name, reason),
      get: (name, start) =>
        new Proxy(real.get(name, start), {
          get: (stub, method: string) => (...args: unknown[]) =>
            stub.idleDayCall!(Date.now(), (counts: FacetCounts) => world.facet(ctx.id, counts), method, args),
        }),
    };
    Object.defineProperty(ctx, 'facets', { configurable: true, value: facets });
    super(ctx, { ...appEnvOf(env), SCOPE_LOADER: env.SCOPE_LOADER, SCOPE_FACET: env.SCOPE_FACET } as never);
    built.add(ctx);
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
    built.add(ctx);
  }
}
