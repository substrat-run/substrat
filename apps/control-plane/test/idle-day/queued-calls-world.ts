/**
 * The two apps of `queued-calls.test.ts`, as a push leaves them beside the real control plane: one queues a
 * write in the other (`ctx.requestPlatform`, kind `peer-invoke`), and its script carries the platform's
 * delivery broker. Nothing between them is stubbed: the scope hands the call to its broker, the broker asks
 * the control plane through the door an upload binds, and the control plane calls the target's own
 * `/internal` surface through dispatch. Only what a deployment does when it is ill is the suite's to say
 * (`target`).
 */
import { Hono } from 'hono';
import { CloudflareScopeHost, definePlatformDeliveryBrokerDO, defineScopeDO } from '@substrat-run/adapter-cloudflare';
import { moduleManifest, PEER_INVOKE_KIND, peerInvokePayload, PLATFORM_BROKER_BINDING, SCOPE_PROMPTS_BINDING, SEND_EMAIL_KIND, type PermissionKey } from '@substrat-run/contracts';
import { assertAllowed, undeclaredOperations, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import * as controlPlane from '../../src/worker.js';

export const CALLER = 'acme/caller';
export const TARGET = 'acme/target';

type Handler = OperationHandler<never, unknown>;
const key = (k: string) => k as PermissionKey;
const shape = { version: '1.0.0', kernelContract: '^0.0.1', migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [] };

/** Queues one call, or one mail, and nothing else. */
const callerModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    ...shape, id: '@test/caller', permissions: [{ key: 'caller:send', description: 'queue a call' }], events: { emits: [], consumes: [] }, entitlementKey: 'caller',
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture: it queues a call in another app', {
    'caller/send': (async (ctx, { operation, call }: { operation: string; call: string }) => {
      assertAllowed(await ctx.check(key('caller:send')));
      return { id: ctx.requestPlatform({ kind: PEER_INVOKE_KIND, payload: { vertical: TARGET, operation, input: { call } } }) };
    }) as Handler,
    'caller/mail': (async (ctx) => {
      assertAllowed(await ctx.check(key('caller:send')));
      return { id: ctx.requestPlatform({ kind: SEND_EMAIL_KIND, payload: { to: ['a@example.com'], subject: 's', text: 't' } }) };
    }) as Handler,
  }),
};

/** Every write is a row of its own, so one made twice is seen. */
const targetModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    ...shape,
    id: '@test/target',
    permissions: [
      { key: 'target:write', description: 'write a line' },
      { key: 'target:start', description: 'start the long write' },
      { key: 'target:sign', description: 'sign the long write' },
    ],
    events: { emits: [{ type: 'target.written', schemaVersion: 1 }], consumes: [] },
    entitlementKey: 'target',
    peers: [{ vertical: CALLER, operations: ['target/write', 'target/start'], permissions: ['target:write', 'target:start'] }],
  }),
  jobs: {
    'long-write': {
      version: 1,
      start: { permission: key('target:start') },
      payload: peerInvokePayload.shape.input,
      process: { holdMs: 3 * 3_600_000, approvals: { sign: { permission: key('target:sign') } } },
      permissions: [key('target:write')],
    },
  },
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE target_lines (n INTEGER PRIMARY KEY, line TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture: it takes the calls of another app', {
    'target/write': (async (ctx, { call }: { call: string }) => {
      assertAllowed(await ctx.check(key('target:write')));
      ctx.sql.exec('INSERT INTO target_lines (line) VALUES (?)', [call]);
      ctx.emit({ type: 'target.written', schemaVersion: 1, entity: { entityType: 'target-line', entityId: call }, piiClass: 'none', payload: { call } });
      return { call };
    }) as Handler,
    'target/start': (async (ctx, { call }: { call: string }) => {
      assertAllowed(await ctx.check(key('target:start')));
      return ctx.jobs.start('long-write', { instance: call, payload: { call } });
    }) as Handler,
    'target/sign': (async (ctx, { call }: { call: string }) => ctx.jobs.approve('long-write', { instance: call, approval: 'sign', approved: true })) as Handler,
  }),
};

/** How the target's deployment is, and what reached its door. */
export const target = {
  /**
   * `away`: no answer from the deployment. `refusing`: 500 before the door. `losing`: the door runs the call
   * and its answer is lost on the way back, which a caller cannot tell from `refusing`.
   */
  health: 'well' as 'well' | 'away' | 'refusing' | 'losing',
  /** Calls the control plane made into the target's `vertical-invoke` door, the unanswered ones included. */
  asked: 0,
};

/** The caller's own asks: whether the one a scope makes as it first hears that it is live is lost on the way, and whether its broker's are declined. */
export const asks = { loseLive: false, lostLive: 0, decline: false, declined: 0 };

interface AppEnv {
  SCOPE: DurableObjectNamespace;
  PLATFORM_SECRET: string;
  [binding: string]: unknown;
}

const envOf = (env: Record<string, unknown>, app: string): AppEnv => ({
  SCOPE: env[app === CALLER ? 'QUEUE_CALLER' : 'QUEUE_TARGET'] as DurableObjectNamespace,
  PLATFORM_SECRET: env.PLATFORM_SECRET as string,
  SUBSTRAT_VERTICAL: app,
  ...(app === CALLER ? { [PLATFORM_BROKER_BINDING]: env.QUEUE_BROKER } : {}),
  [SCOPE_PROMPTS_BINDING]: {
    fetch: async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { source?: string; broker?: boolean };
      if (asks.loseLive && body.source === 'scope' && body.broker === true) {
        asks.lostLive++;
        throw new Error('the ask was lost');
      }
      if (asks.decline && body.source !== 'scope' && body.broker === true) {
        asks.declined++;
        return Response.json({ broker: 'declined' });
      }
      return new controlPlane.ScopePrompts({ props: { app } } as unknown as ExecutionContext, env as never).fetch(new Request(url, init));
    },
  },
});

const MODULES: Record<string, ModuleRegistration> = { [CALLER]: callerModule, [TARGET]: targetModule };

/** An app's own host, as its script makes it. */
export function appHost(env: Record<string, unknown>, app: string): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope: envOf(env, app).SCOPE });
  host.registerModule(MODULES[app]!);
  if (app === TARGET) {
    host.registerJob(targetModule.manifest.id, 'long-write', async (pass) => {
      const { call } = pass.payload as { call: string };
      await pass.approval('sign');
      await pass.step('write', async () => (await pass.scope()).invoke('target/write', { call }));
      return { done: true };
    });
  }
  return host;
}

const surfaceOf = (env: Record<string, unknown>, app: string) => {
  const door = new Hono<{ Bindings: AppEnv }>();
  const roles = app === CALLER
    ? [{ key: 'admin', permissions: [key('caller:send')], source: 'vertical' as const }]
    : [{ key: 'admin', permissions: [key('target:write'), key('target:start'), key('target:sign')], source: 'vertical' as const }];
  mountPlatformSurface(door, { platformSecret: (e) => e.PLATFORM_SECRET, hostFor: () => appHost(env, app), roles, ownerRoleKey: 'admin' });
  return (request: Request, ctx: ExecutionContext) => door.fetch(request, envOf(env, app), ctx);
};

/** One app's `/internal` surface, as the control plane's dispatch reaches it. */
export function deployment(env: Record<string, unknown>, app: string) {
  const serve = surfaceOf(env, app);
  return async (request: Request, ctx: ExecutionContext): Promise<Response> => {
    if (app !== TARGET) return serve(request, ctx);
    if (new URL(request.url).pathname === '/internal/vertical-invoke') target.asked++;
    if (target.health === 'away') throw new Error('Worker not found.');
    if (target.health === 'refusing') return new Response('internal error', { status: 500 });
    const answer = await serve(request, ctx);
    if (target.health === 'losing' && new URL(request.url).pathname === '/internal/vertical-invoke') {
      await answer.body?.cancel();
      return new Response('internal error', { status: 500 });
    }
    return answer;
  };
}

const CallerBase = defineScopeDO([callerModule], {});
export class QueueCallerDO extends CallerBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, envOf(env, CALLER) as never);
  }
}

const TargetBase = defineScopeDO([targetModule], {});
export class QueueTargetDO extends TargetBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, envOf(env, TARGET) as never);
  }
}

/** The broker keeps the `Date.now` of its definition, which is the real one: hand it one that reads the suite's clock. */
const BrokerBase = (() => {
  const real = Date;
  const { now } = real;
  real.now = () => (globalThis.Date === real ? now() : globalThis.Date.now());
  try {
    // No real waits between its looks at a call it handed to the drain.
    return definePlatformDeliveryBrokerDO({ settleWaitsMs: [0, 0, 0] });
  } finally {
    real.now = now;
  }
})();
export class QueueBrokerDO extends BrokerBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, envOf(env, CALLER) as never);
  }
}
