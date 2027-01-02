import { WorkerEntrypoint } from 'cloudflare:workers';
import egress, { type Env as EgressEnv, type OutboundPolicy } from '../src/worker.js';
import { handleConnectorCall, type Env as RouterEnv } from '../../router/src/worker.js';

/**
 * The router and the egress worker for typed-host-hop.workerd.test.ts (#4846): the production
 * `handleConnectorCall` dispatching into an app, whose requests leave through the production egress
 * worker. Miniflare's local dispatch namespace hosts no user worker, so the Worker Loader runs the app
 * with its `globalOutbound` pointed at the egress worker, the outbound parameters of that one dispatch
 * in its props, which is where the dispatch namespace would put them.
 */
interface HopEnv extends EgressEnv {
  LOADER: WorkerLoader;
  /** The router's signing key, without which it makes no call. */
  WIRE_ROUTER_KEY: string;
}

export class Egress extends WorkerEntrypoint<HopEnv, { OUTBOUND_POLICY: OutboundPolicy }> {
  override async fetch(request: Request): Promise<Response> {
    return egress.fetch(request, { ...this.env, OUTBOUND_POLICY: this.ctx.props.OUTBOUND_POLICY }, this.ctx);
  }
}

/**
 * The app: makes every request the connection's `tries` field lists, and reports what came back. A sweep
 * (typed-host-sweep.workerd.test.ts) answers as a connector does, with the report in the state it keeps.
 */
const APP = `export default {
  async fetch(request) {
    const { role, connection, bindings } = await request.json();
    const answer = (result, state = []) => Response.json({ ok: true, result, state, uses: [] });
    if (role === 'probe-candidate') return answer({ ok: true, accountRef: null, accountLabel: null, error: null });
    const out = {};
    for (const url of JSON.parse(connection.secret.tries)) {
      try {
        const res = await fetch(url, { method: 'PUT', body: 'x' });
        await res.text();
        out[url] = res.status + (res.headers.get('x-substrat-egress') ? ' by the platform' : '');
      } catch (e) {
        out[url] = String(e);
      }
    }
    const seen = [{ key: 'seen', value: out }];
    if (role === 'sweep') return answer({ landed: 0, more: false }, seen);
    if (role === 'sweep-connection') return answer({ scopes: bindings.map((b) => ({ scopeId: b.scopeId, land: [] })), more: false }, seen);
    return Response.json(out);
  },
};`;

export default class Router extends WorkerEntrypoint<HopEnv> {
  override async fetch(request: Request): Promise<Response> {
    const { target, call } = (await request.json()) as { target: unknown; call: unknown };
    const exports = (this.ctx as unknown as { exports: { Egress(options: { props: unknown }): Fetcher } }).exports;
    const DISPATCH = {
      get: (_ref: string, _args: unknown, options: { outbound: unknown }) =>
        this.env.LOADER.load({
          compatibilityDate: '2026-07-01',
          mainModule: 'app.js',
          modules: { 'app.js': APP },
          env: {},
          globalOutbound: exports.Egress({ props: options.outbound }),
        }).getEntrypoint(),
    };
    return Response.json(await handleConnectorCall({ WIRE_ROUTER_KEY: this.env.WIRE_ROUTER_KEY, DISPATCH } as unknown as RouterEnv, target, call));
  }
}
