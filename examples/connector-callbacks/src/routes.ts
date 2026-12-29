/**
 * The fixture's own routes (#3523): the calls only the worker can make, because they need a PROVEN caller,
 * which a call from inside a Durable Object is not. Both are up-calls carrying the platform credential the
 * deployment is handed, and answer the control plane's status and body as they came. This is a test
 * fixture, not a pattern to copy.
 *
 * `POST /api/callbacks/hook` stores the team's `fixture.hook` connection with the signing secret the person typed
 * into the page (it is sent once, to the platform, and never stored here or echoed), and keeps its id. It does not
 * bind it: the module declares the landing for every install (`src/module.ts` leaves `bind` out), so the platform's
 * next connector pass binds it, and an app that asks for the bind itself is refused. Once it is bound, and `CONNECTOR_WEBHOOKS` is on, the provider's calls land here. A second press replaces the secret of the
 * same connection, which stays bound.
 * `POST /api/callbacks/idp` asks the platform for the consent round of `fixture.idp` and answers the address to
 * send the browser to (a one-time signed state, shown once); it works once `APP_CONNECTOR_OAUTH` is on and
 * the platform holds the app's OAuth client.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled with
 * the entry (`tsconfig.worker.json`).
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { globalFetch } from '@substrat-run/kernel';
import { OAUTH_HOST } from './connectors.js';
import type { EntryRoutes, Env } from './worker.js';

/** `CONTROL_PLANE_URL` is injected into every pushed vertical; the generated `Env` does not name it. */
type FixtureEnv = Env & { CONTROL_PLANE_URL?: string };

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  async function authorized(c: Context<{ Bindings: Env }>) {
    const scope = await stub(c);
    const { principal } = await scope.invoke<{ principal: string }>('callbacks/authorize-relay', {});
    const env = c.env as FixtureEnv;
    if (!env.CONTROL_PLANE_URL) throw new HTTPException(503, { message: 'no CONTROL_PLANE_URL: this fixture runs only where the platform pushed it' });
    return { scope, principal, node: nodeFor(c.req.raw, c.env), cp: { url: env.CONTROL_PLANE_URL.replace(/\/+$/, ''), secret: env.PLATFORM_SECRET } };
  }

  async function post(cp: { url: string; secret?: string }, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const res = await globalFetch(`${cp.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cp.secret ? { [PLATFORM_SECRET_HEADER]: cp.secret } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* the platform's own words, as they came */
    }
    return { status: res.status, body: parsed };
  }

  app.post('/api/callbacks/hook', async (c) => {
    const typed = (await c.req.json().catch(() => null)) as { signingSecret?: unknown } | null;
    const signingSecret = typeof typed?.signingSecret === 'string' ? typed.signingSecret : '';
    if (signingSecret.length < 16 || signingSecret.length > 200) throw new HTTPException(400, { message: 'signingSecret: type a value of 16 to 200 characters of your own' });
    const { scope, principal, node, cp } = await authorized(c);
    const made = await post(cp, '/internal/connections/upsert', {
      tenantId: node.tenantId,
      scopeId: node.scopeId,
      provider: 'fixture.hook',
      label: 'connector-callbacks fixture',
      secret: { signingSecret },
      externalAccountRef: 'fixture-hook',
      // Only the platform can make the address a provider calls, and it answers it to a request that asks.
      webhookAddress: true,
      createdBy: principal,
    });
    const { connectionId, webhookAddress } = (made.body ?? {}) as { connectionId?: unknown; webhookAddress?: unknown };
    if (made.status !== 200 || typeof connectionId !== 'string') return c.json({ step: 'store', status: made.status, body: made.body }, made.status === 200 ? 502 : (made.status as 400));
    await scope.invoke('callbacks/remember-connection', { provider: 'fixture.hook', connectionId });
    // Shown once to the person who asked, and kept nowhere. Null where the platform takes no webhook.
    return c.json({ step: 'done', connectionId, webhookAddress: typeof webhookAddress === 'string' ? webhookAddress : null });
  });

  app.post('/api/callbacks/idp', async (c) => {
    // No host listed in package.json `substrat.outbound`: no provider is declared, and no stand-in answers for one.
    if (OAUTH_HOST === undefined) return c.json({ step: 'round', error: 'no provider host: list it in package.json substrat.outbound and push again' }, 409);
    const { scope, principal, node, cp } = await authorized(c);
    const round = await post(cp, '/internal/connections/connect-url', {
      tenantId: node.tenantId,
      scopeId: node.scopeId,
      provider: 'fixture.idp',
      createdBy: principal,
    });
    const url = (round.body as { url?: unknown } | null)?.url;
    if (round.status !== 200 || typeof url !== 'string') return c.json({ step: 'round', status: round.status, body: round.body }, round.status as 400);
    void scope;
    return c.json({ step: 'done', url });
  });
}
