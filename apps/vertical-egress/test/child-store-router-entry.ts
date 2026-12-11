import { ControlPlaneDO } from '../../../packages/adapter-cloudflare/src/control-plane-do.js';
import { ScopeStoreCalls as RouterStoreCalls } from '../../router/src/store-calls-entry.js';

/**
 * The router of child-store-hop.workerd.test.ts: its production entrypoint, over a real directory
 * object. Miniflare's local dispatch namespace hosts no user worker, so `DISPATCH.get` fetches the
 * calling app or the one store script the suite bound, by the name the router chose.
 */

/** The directory the router reads, with its rows written by the suite. */
export class SeededControlPlaneDO extends ControlPlaneDO {
  seed(statements: Array<[string, ...unknown[]]>): void {
    for (const [sql, ...params] of statements) this.ctx.storage.sql.exec(sql, ...params);
  }
}

export class ScopeStoreCalls extends RouterStoreCalls {
  constructor(ctx: ExecutionContext, env: Record<string, unknown>) {
    const { STORE, STORE_SCRIPT, APP, SERVING } = env as { STORE: Fetcher; STORE_SCRIPT: string; APP: Fetcher; SERVING: string };
    const scripts: Record<string, Fetcher> = { [STORE_SCRIPT]: STORE, [SERVING]: APP };
    const get = (name: string) => scripts[name] ?? { fetch: async () => new Response('wrong script', { status: 500 }) };
    super(ctx, { ...env, DISPATCH: { get } } as never);
  }
}

export default {
  async fetch(request: Request, env: { CONTROL_PLANE: DurableObjectNamespace<SeededControlPlaneDO> }): Promise<Response> {
    const ask = (await request.json()) as { seed: Array<[string, ...unknown[]]> };
    await env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')).seed(ask.seed);
    return new Response(null, { status: 204 });
  },
};
