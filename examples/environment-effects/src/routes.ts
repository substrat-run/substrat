/**
 * The fixture's own route (#3523): where the browser is sent to store the loopback mail connection.
 *
 * - `POST /api/fixture/connect {owner}` writes a `connect-credential` request in the scope
 *   (`fixture/request-connect`: the scope's own connection, the default, or the tenant's) and answers the
 *   address of the platform's own form for it. The page sends the browser there. The person types the
 *   sender addresses into that form, and the platform stores the connection and settles the request
 *   (K-58 step 6, #3374 decision (b)). In the scope of a named environment given connections of its own,
 *   the scope's own is what reconciles that scope (D-83, #3530 step 6).
 *
 * There is no up-call and no platform credential here: the address is a plain string built from the
 * request's id (`connectCredentialUrl`). The synchronous mail relay this fixture used to call is gone
 * with the shared credential. Queued mail (`POST /api/mails`) is the one mail path. This is a test
 * fixture, not a pattern to copy.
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
    const body = (await c.req.json().catch(() => ({}))) as { owner?: unknown };
    const owner = body.owner === 'tenant' ? 'tenant' : 'scope';
    const scope = await stub(c);
    // The permission check is the operation's first line; the browser comes back to this page.
    const { requestId } = await scope.invoke<{ requestId: string }>('fixture/request-connect', { owner, returnUrl: new URL('/', c.req.url).toString() });
    const node = nodeFor(c.req.raw, c.env);
    return c.json({ step: 'form', url: connectCredentialUrl(env.CONTROL_PLANE_URL, { tenantId: node.tenantId, scopeId: node.scopeId, requestId }) });
  });
}
