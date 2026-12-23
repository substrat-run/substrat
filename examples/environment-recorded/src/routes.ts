/**
 * The fixture's own route (#3523): the one call only the worker can make, because it needs a PROVEN
 * caller, which a call from inside a Durable Object is not.
 *
 * `POST /api/fixture/connect` stores this scope's own WooCommerce connection with an invented key for
 * an invented store (`https://shop.invalid`), binds it to this scope, and keeps its id for the requests
 * the scope makes. Press it while the environment holds a recording for `woocommerce` (README step 6): the platform then
 * stores the key unchecked and asks the store nothing. With none it would ask the store which account the key
 * is for, and `shop.invalid` cannot answer. Nothing here is a real account, and no value is typed in.
 *
 * Both up-calls (`/internal/connections/upsert`, `/internal/connections/bind`) carry the platform
 * credential the deployment is handed, and answer the control plane's status and body as they came. This
 * is a test fixture, not a pattern to copy.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { globalFetch } from '@substrat-run/kernel';
import type { EntryRoutes, Env } from './worker.generated.js';

/** `CONTROL_PLANE_URL` is injected into every pushed vertical; the generated `Env` does not name it. */
type FixtureEnv = Env & { CONTROL_PLANE_URL?: string };

/** An invented store: `.invalid` never resolves, so nothing can answer for it but a recording. */
const STORE = 'shop.invalid';
const SECRET = { storeUrl: `https://${STORE}`, consumerKey: 'ck_invented', consumerSecret: 'cs_invented' };

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  async function authorized(c: Context<{ Bindings: Env }>) {
    const scope = await stub(c);
    const { principal } = await scope.invoke<{ principal: string }>('fixture/authorize-relay', {});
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

  app.post('/api/fixture/connect', async (c) => {
    const { scope, principal, node, cp } = await authorized(c);
    const made = await post(cp, '/internal/connections/upsert', {
      tenantId: node.tenantId,
      scopeId: node.scopeId,
      provider: 'woocommerce',
      label: 'environment-recorded fixture',
      secret: SECRET,
      externalAccountRef: STORE,
      createdBy: principal,
      owner: 'scope',
    });
    const connectionId = (made.body as { connectionId?: unknown } | null)?.connectionId;
    if (made.status !== 200 || typeof connectionId !== 'string') return c.json({ step: 'store', ...made }, made.status as 400);
    const bound = await post(cp, '/internal/connections/bind', { tenantId: node.tenantId, scopeId: node.scopeId, connectionId, boundBy: principal });
    if (bound.status !== 200) return c.json({ step: 'bind', connectionId, ...bound }, bound.status as 400);
    await scope.invoke('fixture/remember-connection', { connectionId });
    return c.json({ step: 'done', connectionId, store: made.body, bind: bound.body });
  });
}
