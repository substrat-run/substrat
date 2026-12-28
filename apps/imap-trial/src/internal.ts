/**
 * The two routes every install of an app needs from the platform (K-31): `/internal/provision`, which the control plane
 * calls once when a team installs the app, and `/internal/configure`, through which the dashboard's Env tab delivers the
 * five settings. Both answer only a call carrying the platform's secret (`assertPlatformCall`, as every vertical's do).
 * The app has no scope data, no owner and no seat, so provision keeps nothing and answers the ids it was given;
 * configure keeps the settings, per scope; delete-scope, which uninstalling reaches, removes them. Bodies are read in the
 * shape the platform sends and any extra field is let through, so a later one breaks nothing. No value is ever written to a
 * log or an answer: the answer counts entries.
 */
import { assertPlatformCall, PlatformCallError, ROUTED_ID } from '@substrat-run/vertical-host';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

export interface InternalDeps<Env extends object> {
  platformSecret(env: Env): string | undefined;
  /** Applies delivered entries for a scope (the trial's one object). */
  configure(env: Env, scope: string, entries: { key: string; value: string }[]): Promise<number>;
  /** Removes what was kept for a scope. */
  forget(env: Env, scope: string): Promise<void>;
}

const isId = (v: unknown): v is string => typeof v === 'string' && ROUTED_ID.test(v);

async function jsonOf(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HTTPException(400, { message: 'a JSON object is expected' });
  return body as Record<string, unknown>;
}

function entriesOf(raw: unknown): { key: string; value: string }[] {
  if (!Array.isArray(raw)) throw new HTTPException(400, { message: 'entries must be a list' });
  return raw.map((e: unknown) => {
    const { key, value } = (e ?? {}) as { key?: unknown; value?: unknown };
    if (typeof key !== 'string' || key === '' || typeof value !== 'string') throw new HTTPException(400, { message: 'each entry is a key and a string value' });
    return { key, value };
  });
}

export function mountInternal<Env extends object>(app: Hono<{ Bindings: Env }>, deps: InternalDeps<Env>): void {
  app.use('/internal/*', async (c, next) => {
    try {
      assertPlatformCall(c.req.raw.headers, { expectedSecret: deps.platformSecret(c.env) });
    } catch (e) {
      if (e instanceof PlatformCallError) throw new HTTPException(403, { message: e.message });
      throw e;
    }
    await next();
  });

  app.post('/internal/provision', async (c) => {
    const body = await jsonOf(c.req.raw);
    if (!isId(body.tenantId) || !isId(body.scopeId) || typeof body.owner !== 'string') throw new HTTPException(400, { message: 'tenantId, scopeId and owner are expected' });
    // Nothing here can reserve a seat for an address: said before anything is written, as a vertical without the hook says it.
    if (body.ownerEmail !== undefined) throw new HTTPException(501, { message: 'this app keeps no owner seat to reserve for an address' });
    // The install form's settings ride with provisioning, as with every app; kept the way an Env tab save is.
    if (body.config !== undefined && body.config !== null) {
      const config = body.config as Record<string, unknown>;
      await deps.configure(c.env, body.scopeId, Object.entries(config).filter((e): e is [string, string] => typeof e[1] === 'string').map(([key, value]) => ({ key, value })));
    }
    return c.json({ tenantId: body.tenantId, scopeId: body.scopeId, owner: body.owner }, 201);
  });

  app.post('/internal/configure', async (c) => {
    const body = await jsonOf(c.req.raw);
    if (!isId(body.tenantId) || !isId(body.scopeId)) throw new HTTPException(400, { message: 'tenantId and scopeId are expected' });
    const entries = entriesOf(body.entries);
    // An empty list is a call that asks what the instance enforces: it changes nothing, and is answered.
    await deps.configure(c.env, body.scopeId, entries);
    return c.json({ scopeId: body.scopeId, entries: entries.length });
  });

  // What uninstalling the app reaches (`vertical.deleteScope`): the install's settings go with it.
  app.post('/internal/delete-scope', async (c) => {
    const body = await jsonOf(c.req.raw);
    if (!isId(body.scopeId)) throw new HTTPException(400, { message: 'scopeId is expected' });
    await deps.forget(c.env, body.scopeId);
    return c.json({ deleted: body.scopeId });
  });
}
