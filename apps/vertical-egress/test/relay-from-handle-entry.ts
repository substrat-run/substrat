import { WorkerEntrypoint } from 'cloudflare:workers';
import { checkRelayCaller, platformCallRefusal, type RelayRoute, relayGatewayRequest, scopeNamedBy } from '../../control-plane/src/relay-caller.js';

/**
 * The control plane's relay, as relay-from-handle.workerd.test.ts needs it: the real `relayGatewayRequest`,
 * `platformCallRefusal` (the route's check with `proofSuffices`) and `checkRelayCaller`, over a stand-in
 * route that answers what it admitted. The routes themselves are not under test here, so what it answers
 * is the verdict: whether a caller was proven, which, and whether the shared credential was needed.
 */
/**
 * The directory's word on a scope, for the sibling cases: S03 is an active scope of the caller's own app, S04 an
 * active scope of another app, S05 one of the caller's app that is not active; any other scope is unknown.
 */
const directory = async (_tenant: string, scope: string) =>
  scope === '01JZ0000000000000000000S03'
    ? { vertical: 'tock', status: 'active' }
    : scope === '01JZ0000000000000000000S04'
      ? { vertical: 'other', status: 'active' }
      : scope === '01JZ0000000000000000000S05'
        ? { vertical: 'tock', status: 'paused' }
        : undefined;

export class Gateway extends WorkerEntrypoint<{ PLATFORM_SECRET: string }> {
  override async fetch(request: Request): Promise<Response> {
    const served = relayGatewayRequest(request);
    if (served instanceof Response) return served;
    const body: unknown = await served.clone().json().catch(() => ({}));
    const named = scopeNamedBy(body);
    const refusal = platformCallRefusal(served, this.env, { proofSuffices: true });
    if (refusal) return refusal;
    const verdict = await checkRelayCaller(served, {}, named, directory, new URL(served.url).pathname as RelayRoute);
    return Response.json({ path: new URL(served.url).pathname, named, verdict, credentialSent: served.headers.has('x-substrat-platform') });
  }
}

export default {
  fetch: () => new Response('relay entrypoint only', { status: 404 }),
};
