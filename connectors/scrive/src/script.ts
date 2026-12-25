/**
 * Scrive's reconcile as its own Worker script (docs/rfc/connector-scripts.md §5.1: a reconcile over the hop
 * that lands through a door the router signs; a pilot, test environment only).
 *
 * Deployed into the vertical dispatch namespace as `substrat-connector-scrive`, so the router dispatches it
 * with an outbound policy naming the call's one connection, and every request it makes, to Scrive or to the
 * platform's landing door, leaves through the egress worker. It declares no binding at all (`wrangler.jsonc`):
 * no storage, no secret, no service. A call carries the credential and its binding, the ledger row, the
 * provider base and the door; the answer carries the ledger's writes, which the control plane applies.
 * Nothing outlives the call.
 */
import { globalFetch } from '@substrat-run/kernel';
import { serveScriveScriptCall } from './remote.js';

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
    let body: unknown = null;
    if (request.method === 'POST') {
      try {
        body = await request.json();
      } catch {
        return json({ error: 'a connector call is a JSON body' }, 400);
      }
    }
    const answer = await serveScriveScriptCall(new URL(request.url).pathname, request.method, body, { fetch: globalFetch });
    return json(answer.body, answer.status);
  },
};
