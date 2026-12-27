/**
 * The Bolagsverket connector as its own Worker script (docs/rfc/connector-scripts.md, phase 1).
 *
 * Deployed into the vertical dispatch namespace as `substrat-connector-bolagsverket`, so the router
 * dispatches it with an outbound policy and every provider call leaves through the egress worker.
 * It declares no binding at all (`wrangler.jsonc`): no storage, no secret, no service. What it
 * needs arrives in the call, and nothing outlives the call.
 *
 * The signed door (§3.5, `wire-door.ts`) stands in front of every call. With no router key list in the
 * script's configuration, which is the case in every environment today, it lets everything through as
 * before; every answer says the script's wire state in its `x-substrat-wire-state` header.
 */
import { globalFetch } from '@substrat-run/kernel';
import { serveBolagsverketCall } from './remote.js';
import { scriptWireDoor, WIRE_STATE_HEADER } from './wire-door.js';

export default {
  async fetch(request: Request, env?: unknown): Promise<Response> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    let state: string | null = null;
    const json = (body: unknown, status: number): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...(state ? { [WIRE_STATE_HEADER]: state } : {}) },
      });
    // The body is read once, as the text the envelope's digest is over, and the call that runs is parsed
    // from those same bytes.
    let text: string | null = null;
    let body: unknown = null;
    let parsed = true;
    if (request.method === 'POST') {
      text = await request.text();
      try {
        body = JSON.parse(text);
      } catch {
        parsed = false;
      }
    }
    const role = body !== null && typeof body === 'object' ? (body as { role?: unknown }).role : undefined;
    const door = await scriptWireDoor({ env, request, text, role, nowSeconds });
    state = door.state;
    if (door.refused) return json({ error: door.error }, door.status);
    if (!parsed) return json({ error: 'a connector call is a JSON body' }, 400);
    const answer = await serveBolagsverketCall(new URL(request.url).pathname, request.method, body, globalFetch);
    return json(answer.body, answer.status);
  },
};
