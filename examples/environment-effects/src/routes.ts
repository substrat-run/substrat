/**
 * The fixture's own routes (#3523): the two calls only the worker can make, because each needs a
 * PROVEN caller, which a call from inside a Durable Object is not.
 *
 * - `POST /api/fixture/connect {addresses, owner}` stores a loopback mail connection: the scope's own
 *   (`owner: 'scope'`, the default) or the tenant's. In the scope of a named environment given
 *   connections of its own, the scope's own is what reconciles that scope (D-83, #3530 step 6).
 * - `POST /api/fixture/relay-mail {to, from?, scopeId?}` sends one mail through the control plane's
 *   synchronous email relay. `scopeId` names another scope than the caller's, which the relay must
 *   refuse: the "install names the environment's scope" case.
 *
 * Each answers the control plane's status and body as they came, so a refusal reads in the
 * platform's own words. Both up-calls carry the platform credential the deployment is handed:
 * `/internal/connections/upsert` and `/internal/email/send` have no other transport today (#3374).
 * This is a test fixture, not a pattern to copy.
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

const LOOPBACK_MAIL = 'loopback-mail';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  /** The permission check (in the module), then the routed scope and the control plane to call. */
  async function authorized(c: Context<{ Bindings: Env }>) {
    const scope = await stub(c);
    const { principal } = await scope.invoke<{ principal: string }>('fixture/authorize-relay', {});
    const env = c.env as FixtureEnv;
    if (!env.CONTROL_PLANE_URL) throw new HTTPException(503, { message: 'no CONTROL_PLANE_URL: this fixture runs only where the platform pushed it' });
    return { principal, node: nodeFor(c.req.raw, c.env), env: { url: env.CONTROL_PLANE_URL.replace(/\/+$/, ''), secret: env.PLATFORM_SECRET } };
  }

  /** POST to the control plane and answer with its status and body as they came. */
  async function relay(cp: { url: string; secret?: string }, path: string, body: unknown): Promise<Response> {
    const res = await globalFetch(`${cp.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cp.secret ? { [PLATFORM_SECRET_HEADER]: cp.secret } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return new Response(text, { status: res.status, headers: { 'content-type': res.headers?.get('content-type') ?? 'application/json' } });
  }

  app.post('/api/fixture/connect', async (c) => {
    const { principal, node, env } = await authorized(c);
    const body = (await c.req.json().catch(() => ({}))) as { addresses?: unknown; owner?: unknown };
    if (typeof body.addresses !== 'string') throw new HTTPException(400, { message: '`addresses` is the comma-separated sender addresses' });
    const owner = body.owner === 'tenant' ? 'tenant' : 'scope';
    return relay(env, '/internal/connections/upsert', {
      tenantId: node.tenantId,
      scopeId: node.scopeId,
      provider: LOOPBACK_MAIL,
      label: `environment-effects fixture (${owner})`,
      secret: { addresses: body.addresses },
      createdBy: principal,
      owner,
    });
  });

  app.post('/api/fixture/relay-mail', async (c) => {
    const { node, env } = await authorized(c);
    const body = (await c.req.json().catch(() => ({}))) as { to?: unknown; from?: unknown; scopeId?: unknown };
    if (typeof body.to !== 'string') throw new HTTPException(400, { message: '`to` is the recipient address' });
    return relay(env, '/internal/email/send', {
      tenantId: node.tenantId,
      // Another scope than the caller's only when asked: the relay must refuse it.
      scopeId: typeof body.scopeId === 'string' ? body.scopeId : node.scopeId,
      to: body.to,
      ...(typeof body.from === 'string' ? { from: body.from } : {}),
      subject: 'environment-effects fixture (relayed)',
      text: 'A relayed mail from the environment-effects fixture.',
      html: '<p>A relayed mail from the environment-effects fixture.</p>',
    });
  });
}
