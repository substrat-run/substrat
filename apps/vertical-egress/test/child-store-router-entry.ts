import { ControlPlaneDO } from '../../../packages/adapter-cloudflare/src/control-plane-do.js';
import { ScopeStoreCalls as RouterStoreCalls } from '../../router/src/store-calls-entry.js';

/**
 * The router of child-store-hop.workerd.test.ts: its production entrypoint, over a real directory
 * object. Miniflare's local dispatch namespace hosts no user worker, so `DISPATCH.get` fetches the one
 * store script the suite bound, by the name the router chose; and the setting is switched at run time.
 */
let setting: string | undefined;

/** The directory the router reads, with its rows written by the suite. */
export class SeededControlPlaneDO extends ControlPlaneDO {
  seed(statements: Array<[string, ...unknown[]]>): void {
    for (const [sql, ...params] of statements) this.ctx.storage.sql.exec(sql, ...params);
  }
}

export class ScopeStoreCalls extends RouterStoreCalls {
  constructor(ctx: ExecutionContext, env: Record<string, unknown>) {
    const { STORE, STORE_SCRIPT } = env as { STORE: Fetcher; STORE_SCRIPT: string };
    const get = (name: string) => (name === STORE_SCRIPT ? STORE : { fetch: async () => new Response('wrong script', { status: 500 }) });
    super(ctx, { ...env, CHILD_STORE_CALLS: setting, DISPATCH: { get } } as never);
  }
}

export default {
  async fetch(request: Request, env: { CONTROL_PLANE: DurableObjectNamespace<SeededControlPlaneDO> }): Promise<Response> {
    const ask = (await request.json()) as { setting?: string | null; seed?: Array<[string, ...unknown[]]> };
    if (ask.setting !== undefined) setting = ask.setting ?? undefined;
    if (ask.seed) await env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')).seed(ask.seed);
    return new Response(null, { status: 204 });
  },
};
