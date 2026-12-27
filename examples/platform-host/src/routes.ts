/**
 * The fixture's one route of its own, which runs in the routes facet (`substrat.entry.routesFacet`,
 * scope-facets.md §9): `GET /api/fixture/where` answers who called and which tenant and scope the
 * platform routed the call to. The operation is the permission check; the node is the routed one,
 * read through the door handle. A route that reached one of the script's bindings would not compile:
 * `RoutesEnv` holds the two handles alone.
 *
 * Written against the `RoutesEnv` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Hono } from 'hono';
import type { EntryRoutes, RoutesEnv } from './worker.generated.js';

export function mountRoutes(app: Hono<{ Bindings: RoutesEnv }>, { stub, nodeFor }: EntryRoutes): void {
  app.get('/api/fixture/where', async (c) => {
    const { principal } = await (await stub(c)).invoke<{ principal: string }>('fixture/whoami', {});
    const { tenantId, scopeId } = nodeFor(c.req.raw, c.env);
    return c.json({ principal, tenantId, scopeId });
  });
}
