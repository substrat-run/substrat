/**
 * The fixture's own route (#3523): where the browser is sent to store this scope's own WooCommerce connection.
 *
 * `POST /api/fixture/connect` writes a `connect-credential` request in the scope (`fixture/request-connect`)
 * and answers the address of the platform's own form for it. The page sends the browser there, where the
 * person types the invented key for the invented store (`https://shop.invalid`, README step 6), and the
 * platform stores the connection and sends the browser back (K-58 step 6, #3374 decision (b)). Do it while
 * the environment holds a recording for `woocommerce`: the platform then stores the key unchecked and asks
 * the store nothing. With none it would ask the store which account the key is for, and `shop.invalid`
 * cannot answer. The bind is the module's `POST /api/connection/bind`, a `connection-bind` intent.
 *
 * There is no up-call and no platform credential here: the address is a plain string built from the
 * request's id (`connectCredentialUrl`). This is a test fixture, not a pattern to copy.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { connectCredentialUrl } from '@substrat-run/contracts';
import type { EntryRoutes, Env } from './worker.generated.js';

/** `CONTROL_PLANE_URL` is injected into every pushed vertical; the generated `Env` does not name it. */
type FixtureEnv = Env & { CONTROL_PLANE_URL?: string };

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  app.post('/api/fixture/connect', async (c) => {
    const env = c.env as FixtureEnv;
    if (!env.CONTROL_PLANE_URL) throw new HTTPException(503, { message: 'no CONTROL_PLANE_URL: this fixture runs only where the platform pushed it' });
    const scope = await stub(c);
    // The permission check is the operation's first line; the browser comes back to this page.
    const { requestId } = await scope.invoke<{ requestId: string }>('fixture/request-connect', { returnUrl: new URL('/', c.req.url).toString() });
    const node = nodeFor(c.req.raw, c.env);
    return c.json({ step: 'form', url: connectCredentialUrl(env.CONTROL_PLANE_URL, { tenantId: node.tenantId, scopeId: node.scopeId, requestId }) });
  });
}
