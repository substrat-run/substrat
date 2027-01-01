/**
 * The fixture's one route of its own, which runs in the routes facet (`substrat.entry.routesFacet`,
 * scope-facets.md §9): `GET /api/fixture/where` answers who called and which tenant and scope the
 * platform routed the call to. The operation is the permission check; the node is the routed one,
 * read through the door handle. A route that reached one of the script's bindings would not compile:
 * `RoutesEnv` holds the two handles alone.
 *
 * `GET /api/fixture/mail-in` reads the scope's mail-in address through the door handle
 * (`door.platform.mailInAddress`), the read a routes facet cannot make on its own, since it has no network.
 * The platform's relay answers it only for a proven caller, so on a deployed dispatch a 200 (`address: null`
 * for a scope with no mail-in) shows the call from the door handle arrived as one, and a 403 shows it did
 * not. It writes nothing.
 *
 * Written against the `RoutesEnv` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Hono } from 'hono';
import type { EntryRoutes, RoutesEnv } from './worker.generated.js';

export function mountRoutes(app: Hono<{ Bindings: RoutesEnv }>, { door, stub, nodeFor }: EntryRoutes): void {
  app.get('/api/fixture/where', async (c) => {
    const { principal } = await (await stub(c)).invoke<{ principal: string }>('fixture/whoami', {});
    const { tenantId, scopeId } = nodeFor(c.req.raw, c.env);
    return c.json({ principal, tenantId, scopeId });
  });

  app.get('/api/fixture/mail-in', async (c) => {
    // The operation is the authorizing act, as for every platform call: nobody signed in is refused first.
    await (await stub(c)).invoke('fixture/whoami', {});
    return c.json({ address: await door.platform.mailInAddress(c) });
  });
}
