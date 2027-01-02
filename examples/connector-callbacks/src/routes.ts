/**
 * The fixture's own routes (#3523): where the browser is sent to store a connection or start a round. Each writes
 * a request in the scope and answers the address of the platform's own page for it, a plain string built from the
 * request's id. Neither calls up or holds a platform credential (K-58 step 6, #3374 decision (b)). This is a test
 * fixture, not a pattern to copy.
 *
 * `POST /api/callbacks/hook` writes a `connect-credential` request for the team's `fixture.hook` connection
 * (`callbacks/request-hook`). The platform's form takes the signing secret the person types, stores the connection
 * and sends the browser back; the secret never reaches the app. The page then presses `POST /api/callbacks/keep`
 * (`callbacks/remember-connection`), which keeps the id that request settled with. The app does not bind the
 * connection: the module declares the landing for every install (`src/module.ts` leaves `bind` out), so the
 * platform's next connector pass binds it, and an app that asks for the bind itself is refused. Once it is bound,
 * and `CONNECTOR_WEBHOOKS` is on, the provider's calls land here. The address a provider calls is the platform's
 * to show: the dashboard shows it on the connection, and the app never holds it. Storing again replaces the secret
 * of the same connection, which stays bound.
 * `POST /api/callbacks/idp` writes a `connect-provider` request for `fixture.idp` (`callbacks/request-round`).
 * The platform's page mints the signed state itself and sends the browser on to the provider. It works once
 * `APP_CONNECTOR_OAUTH` is on and the platform holds the app's OAuth client.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled with
 * the entry (`tsconfig.worker.json`).
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { connectCredentialUrl, connectRequestUrl } from '@substrat-run/contracts';
import { OAUTH_HOST } from './connectors.js';
import type { EntryRoutes, Env } from './worker.js';

/** `CONTROL_PLANE_URL` is injected into every pushed vertical; the generated `Env` does not name it. */
type FixtureEnv = Env & { CONTROL_PLANE_URL?: string };

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  /** Write the request through the operation (its first line is the permission check), and answer the page's address. */
  async function ask(c: Context<{ Bindings: Env }>, operation: string, page: typeof connectCredentialUrl): Promise<Response> {
    const env = c.env as FixtureEnv;
    if (!env.CONTROL_PLANE_URL) throw new HTTPException(503, { message: 'no CONTROL_PLANE_URL: this fixture runs only where the platform pushed it' });
    const scope = await stub(c);
    // The platform sends the browser back only to an https address bound to this scope, so a local run names none.
    const back = new URL('/', c.req.url);
    const { requestId } = await scope.invoke<{ requestId: string }>(operation, back.protocol === 'https:' ? { returnUrl: back.toString() } : {});
    const node = nodeFor(c.req.raw, c.env);
    return c.json({ step: 'page', url: page(env.CONTROL_PLANE_URL, { tenantId: node.tenantId, scopeId: node.scopeId, requestId }) });
  }

  app.post('/api/callbacks/hook', (c) => ask(c, 'callbacks/request-hook', connectCredentialUrl));

  app.post('/api/callbacks/idp', (c) => {
    // No host listed in package.json `substrat.outbound`: no provider is declared, and no stand-in answers for one.
    if (OAUTH_HOST === undefined) return c.json({ step: 'round', error: 'no provider host: list it in package.json substrat.outbound and push again' }, 409);
    return ask(c, 'callbacks/request-round', connectRequestUrl);
  });
}
