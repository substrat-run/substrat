/**
 * The control plane's own worker for gate.test.ts, with one door beside it: what a person does in the
 * dashboard, whose sign-in is not here (an install, a connection, a tenant's own list), written through the
 * same `HostAdmin` those screens write through. JavaScript, since the worker's types are workerd's and this
 * package's tests compile against node's.
 */
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import plane from '../../../apps/control-plane/src/worker.ts';
import { secretBoxFor } from '../../../apps/control-plane/src/secret-box.ts';

export * from '../../../apps/control-plane/src/worker.ts';

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== '/__seat') return plane.fetch(request, env, ctx);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
    // [on, method, ...args], in order.
    for (const [on, method, ...args] of await request.json()) await (on === 'host' ? host : host.admin)[method](...args);
    return new Response('ok');
  },
};
