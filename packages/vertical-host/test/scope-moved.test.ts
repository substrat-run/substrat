/**
 * A copy of a scope that is no longer the one served refuses with `scope_moved`; the routes the platform
 * mounts say so to the router with `x-substrat-scope-moved`, naming the scope the request reached. Only those
 * routes: a derived operation route and the peer and connector doors. A route the vertical wrote by hand passes
 * the error to its own handler, and any other refusal keeps the answer it had, with no header. The platform's
 * entry keeps the header only on that refusal: one the app set itself is taken off before the router reads it.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  fromWireFailure,
  PLATFORM_SECRET_HEADER,
  SCOPE_MOVED_HEADER,
  SCOPE_MOVED_REASON,
  scopeId,
  substratError,
  tenantId,
  toWireFailure,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';
import { mountOperations } from '../src/operations-routes.js';
import { withInvocationLog } from '../src/invocation-log.js';

type Env = { PLATFORM_SECRET: string };
const ENV: Env = { PLATFORM_SECRET: 'sekret' };
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
// As it arrives from the scope's object: rebuilt from the wire, not the class that was thrown.
const moved = () => fromWireFailure(toWireFailure(substratError('conflict', 'moved', { reason: SCOPE_MOVED_REASON })));
const other = () => fromWireFailure(toWireFailure(substratError('conflict', 'the period is closed', { reason: 'period_closed' })));

const surface = (fail: () => Error) => {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env: Env) => env.PLATFORM_SECRET,
    hostFor: () =>
      ({
        verticalInvokeLocal: async () => { throw fail(); },
        connectorInvokeLocal: async () => { throw fail(); },
      }) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'lead',
  } as never);
  return app;
};
const post = (app: Hono<{ Bindings: Env }>, path: string, body: Record<string, unknown>) =>
  app.request(path, { method: 'POST', headers: { [PLATFORM_SECRET_HEADER]: ENV.PLATFORM_SECRET, 'content-type': 'application/json' }, body: JSON.stringify(body) }, ENV);
const DOORS = [
  ['/internal/vertical-invoke', { tenantId: t, scopeId: s, caller: { vertical: 'peer', scope: s }, operation: 'noop' }],
  ['/internal/connector-invoke', { connectionId: '01JZ0000000000000000CNN001', tenantId: t, scopeId: s, operation: 'noop', input: {} }],
] as const;

const operations = (fail: () => Error) => {
  const app = new Hono();
  mountOperations(app, { 'item/read': { input: {}, http: { method: 'GET', path: '/items' } } }, async () =>
    ({ scopeId: s, invoke: async () => { throw fail(); } }) as never,
  );
  // A route the vertical wrote itself, reaching the same scope.
  app.get('/api/own', () => { throw fail(); });
  app.onError((_e, c) => c.json({ own: true }, 418));
  return app;
};

describe('a moved copy is named to the router only on the routes the platform mounts', () => {
  it.each(DOORS)('%s answers 409 with the header naming the scope', async (path, body) => {
    const res = await post(surface(moved), path, body);
    expect([res.status, res.headers.get(SCOPE_MOVED_HEADER)]).toEqual([409, s]);
    expect(await res.json()).toMatchObject({ reason: SCOPE_MOVED_REASON });
  });

  it.each(DOORS)('%s keeps another refusal as it was, with no header', async (path, body) => {
    const res = await post(surface(other), path, body);
    expect(res.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
  });

  it('a derived operation route answers with the header; a hand-written one leaves the error to its own handler', async () => {
    const derived = await operations(moved).request('/api/items');
    expect([derived.status, derived.headers.get(SCOPE_MOVED_HEADER)]).toEqual([409, s]);
    const own = await operations(moved).request('/api/own');
    expect([own.status, own.headers.get(SCOPE_MOVED_HEADER)]).toEqual([418, null]);
    const refused = await operations(other).request('/api/items');
    expect(refused.headers.get(SCOPE_MOVED_HEADER)).toBeNull();
  });
});

describe('the platform entry keeps the header only on the store refusal', () => {
  it('a derived refusal keeps it; one the app set itself, or on an answer it rebuilt, is taken off', async () => {
    const app = operations(moved);
    app.get('/api/forged', (c) => c.json({ reason: SCOPE_MOVED_REASON }, 409, { [SCOPE_MOVED_HEADER]: s }));
    app.get('/api/rebuilt', async () => {
      const res = await operations(moved).request('/api/items');
      return new Response(res.body, res);
    });
    const entry = withInvocationLog({ fetch: (req) => app.fetch(req as Request) });
    const at = async (path: string) => {
      const res = (await entry.fetch!(new Request(`https://x.example${path}`), {}, {})) as Response;
      return [res.status, res.headers.get(SCOPE_MOVED_HEADER)];
    };
    expect(await at('/api/items')).toEqual([409, s]);
    expect(await at('/api/forged')).toEqual([409, null]);
    expect(await at('/api/rebuilt')).toEqual([409, null]);
  });
});
