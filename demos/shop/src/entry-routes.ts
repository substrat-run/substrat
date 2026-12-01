/**
 * The shop's HTTP routes (#3523, #3378): the module `substrat.entry.routes` names, which the
 * generated entry mounts behind the door. The shop's operations declare no `http`, so this is its
 * whole surface: the route table in `routes.ts`, every route a wrapper over one operation.
 *
 * Who a route acts as: the signed-in person, or for anyone else the `public` service account,
 * which holds the `public` role and so may browse the catalogue and nothing more. A storefront
 * has no meaning without that answer to "what may someone who has not signed in see". It is not
 * a credential: the operations check the service account on the same path as everyone.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { EntryRoutes, Env } from './worker.generated.js';
import { mountShopRoutes } from './routes.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub }: EntryRoutes): void {
  mountShopRoutes(app, async (c: Context<{ Bindings: Env }>) => {
    if (await door.caller(c)) return stub(c);
    const visitor = await door.service(c, 'public');
    if (!visitor) throw new HTTPException(503, { message: 'the storefront is not provisioned yet' });
    return visitor.scope;
  });
}
