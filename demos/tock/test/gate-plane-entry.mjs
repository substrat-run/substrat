/**
 * The control plane's own worker for gate.test.ts, with three doors beside it. `/__seat`: what a person does in
 * the dashboard, whose sign-in is not here (an install, a tenant's own list), written through the same
 * `HostAdmin` those screens write through. `/__sweep`: one connection's turn in the scheduled pass. `/__unmarked`: takes the host build off an app's record, as an upload does before it sends. JavaScript, since the worker's types are workerd's and this
 * package's tests compile against node's.
 */
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import plane from '../../../apps/control-plane/src/worker.ts';
import { verticalConnectorSweeper } from '@substrat-run/control-plane-api';
import { verticalConnectorDepsFor } from '../../../apps/control-plane/src/vertical-connectors.ts';
import { secretBoxFor } from '../../../apps/control-plane/src/secret-box.ts';

export * from '../../../apps/control-plane/src/worker.ts';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname !== '/__seat' && pathname !== '/__sweep' && pathname !== '/__unmarked') return plane.fetch(request, env, ctx);
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
    if (pathname === '/__sweep') {
      const { actor, tenantId, id } = await request.json();
      const row = (await host.admin.listConnections(actor, { tenantId })).find((c) => c.id === id);
      return Response.json(await verticalConnectorSweeper(verticalConnectorDepsFor(env, host, actor), row)(host, id, { fetch, of: { tenantId } }));
    }
    if (pathname === '/__unmarked') {
      const { actor, slug } = await request.json();
      const rows = await host.admin.listWireAuth(actor, { reach: { fleet: true }, verticalSlug: slug, limit: 50 });
      for (const { record: { platformHost: _, ...record }, ...row } of rows) await host.admin.recordWireAuth(actor, { ...row, record, recordedAt: new Date().toISOString() });
      return Response.json(rows);
    }
    // [on, method, ...args], in order.
    for (const [on, method, ...args] of await request.json()) await (on === 'host' ? host : host.admin)[method](...args);
    return new Response('ok');
  },
};
