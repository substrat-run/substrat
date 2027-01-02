/**
 * The router's two entrypoints gate.test.ts runs, as deployed, with Cloudflare's dispatch stood in for: a
 * dispatched request goes to the suite (`SCRIPTS`) with the script's name and the outbound policy the router
 * gave it, which the suite hands the egress worker on each request the script makes meanwhile.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { ConnectorCalls as Deployed } from '../../../apps/router/src/connector-calls.ts';

export { PeerCalls } from '../../../apps/router/src/peer-calls.ts';

export class ConnectorCalls extends WorkerEntrypoint {
  call(...args) {
    const DISPATCH = {
      get: (script, _args, { outbound }) => ({
        fetch: (request) => {
          const headers = new Headers(request.headers);
          headers.set('x-suite-dispatch', JSON.stringify({ script, policy: outbound.OUTBOUND_POLICY }));
          return this.env.SCRIPTS.fetch(new Request(request, { headers }));
        },
      }),
    };
    return new Deployed(this.ctx, { ...this.env, DISPATCH }).call(...args);
  }
}

export default { fetch: () => new Response('not in this suite', { status: 501 }) };
