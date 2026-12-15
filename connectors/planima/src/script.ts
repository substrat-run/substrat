/**
 * The Planima connector as its own Worker script (docs/rfc/connector-scripts.md, phase 2: a stateful
 * connector over the hop; a pilot, test environment only).
 *
 * Deployed into the vertical dispatch namespace as `substrat-connector-planima`, so the router
 * dispatches it with an outbound policy and every provider call leaves through the egress worker. It
 * declares no binding at all (`wrangler.jsonc`): no storage, no secret, no service. A call carries the
 * credential, the one binding it sweeps, the rows that hold its cursor and the rate window, and the
 * provider host; the answer carries the pages to land and the writes, which the control plane makes.
 * Nothing outlives the call.
 */
import { CONNECTOR_PROBE_PATH } from '@substrat-run/contracts';
import { globalFetch } from '@substrat-run/kernel';
import { runPlanimaCall } from './call.js';

// The runtime's own, declared here rather than taken from a runtime's type package: this package
// compiles against no platform's globals, and these are all its script reads.
interface IncomingCall {
  readonly url: string;
  readonly method: string;
  json(): Promise<unknown>;
}
declare const Response: new (body: string, init: { status: number; headers: Record<string, string> }) => unknown;
declare const URL: new (url: string) => { readonly pathname: string };

const json = (body: unknown, status: number): unknown =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(request: IncomingCall): Promise<unknown> {
    // The connection-level route, which every role this script serves takes (§6.3).
    if (new URL(request.url).pathname !== CONNECTOR_PROBE_PATH) return json({ error: `this connector script serves ${CONNECTOR_PROBE_PATH} only` }, 404);
    if (request.method !== 'POST') return json({ error: 'a connector call is a POST' }, 405);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'a connector call is a JSON body' }, 400);
    }
    const answer = await runPlanimaCall(body, { fetch: globalFetch, hop: true });
    return json(answer.body, answer.status);
  },
};
