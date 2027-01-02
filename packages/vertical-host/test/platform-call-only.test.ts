/**
 * The routes the platform calls that are held by the route itself: with the signed platform switch on, each asks
 * for the platform's verified caller, an envelope whose issuer and actor are both the platform; off, as before.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, SUPERVISOR_SIGNED_PLATFORM_VAR, tenantId } from '@substrat-run/contracts';
import { recordWireVerifiedCaller, wirePlatformCallOnlyPath } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string; [SUPERVISOR_SIGNED_PLATFORM_VAR]?: string };
const SECRET = 'sekret';
const T = tenantId.parse(ulid());
const S = ulid();

/** Method, path and a body the route's own parse would meet; the check runs before either. */
const ROUTES: readonly [string, string, unknown][] = [
  ['POST', '/internal/broker/dead-letters', { tenantId: T }],
  ['POST', '/internal/broker/dead-letters/resend', { tenantId: T, messageId: ulid(), receiver: 'default' }],
  ['POST', '/internal/broker/dead-letters/discard', { tenantId: T, messageId: ulid(), receiver: 'default' }],
  ['POST', '/internal/broker/queue', { tenantId: T }],
  ['POST', '/internal/broker/queue/resume', { tenantId: T, receiver: 'default' }],
  ['POST', '/internal/broker/queue/send-now', { tenantId: T, receiver: 'default' }],
  ['POST', '/internal/broker/move', { tenantId: T, call: { do: 'state' } }],
  ['POST', '/internal/owner-claim', { tenantId: T, scopeId: S, origin: 'https://app.example' }],
  ['POST', '/internal/service-accounts', { tenantId: T, scopeId: S }],
  ['POST', '/internal/owner-transfer', {}],
  ['POST', '/internal/platform-contract', {}],
  ['POST', '/internal/connector-invoke', {}],
  ['POST', '/internal/snapshot', {}],
  ['GET', '/internal/facet-move?scopeId=' + S, undefined],
  ['GET', '/internal/switch-holds', undefined],
  ['POST', '/internal/facet-move', { scopeId: S }],
  ['POST', '/internal/facet-move/withdraw', { scopeId: S }],
  ['POST', '/internal/facet-rollback', { tenantId: T, scopeId: S }],
  ['POST', '/internal/facet-rollback/request', { scopeId: S }],
  ['POST', '/internal/facet-rollback/withdraw', { scopeId: S }],
  ['POST', '/internal/members/invite', {}],
  ['POST', '/internal/import-events', {}],
  ['POST', '/internal/connector-grants', { tenantId: T, scopeId: S }],
  ['POST', '/internal/prune-drained', { scopeId: S }],
  ['POST', '/internal/prune-report-ack', { scopeId: S, upTo: 1 }],
  ['POST', '/internal/platform-requests/route-due', { tenantId: T, scopeId: S }],
  ['POST', '/internal/service-accounts/carry', {}],
  ['GET', '/internal/staff-read/anything', undefined],
  ['POST', '/internal/provision', {}],
  ['POST', '/internal/environment-seat', {}],
  ['POST', '/internal/reconcile', {}],
  ['POST', '/internal/attachment-sweep', {}],
  ['POST', '/internal/people/erase', {}],
];

const mounted = () => {
  const made = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(made, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
  });
  return made;
};
const app = mounted();

const call = (route: (typeof ROUTES)[number], env: Env, verified?: { iss: string; actor: string | null }, on = app) => {
  const [method, path, body] = route;
  const request = new Request(`http://vertical${path}`, {
    method,
    headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (verified) recordWireVerifiedCaller(request, verified as never);
  return on.fetch(request, env);
};

describe('the routes only the control plane signed may reach', () => {
  const on: Env = { PLATFORM_SECRET: SECRET, [SUPERVISOR_SIGNED_PLATFORM_VAR]: 'on' };
  const off: Env = { PLATFORM_SECRET: SECRET };

  it.each(ROUTES)('%s %s: admitted only for the platform\'s verified caller with the switch on, and as before with it off', async (...route) => {
    expect((await call(route as never, on)).status, 'no envelope').toBe(403);
    expect((await call(route as never, on, { iss: 'router', actor: null })).status, 'router').toBe(403);
    expect((await call(route as never, on, { iss: 'router', actor: 'platform' })).status, 'router naming the platform').toBe(403);
    expect((await call(route as never, on, { iss: 'platform', actor: 'platform' })).status, 'platform').not.toBe(403);
    expect((await call(route as never, off)).status, 'switch off').not.toBe(403);
  });

  it('says so, once, when the deployment verifies no platform envelope at all', async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => void warned.push(line);
    try {
      const keyless = { ...on };
      const keyed = { ...on, SUBSTRAT_WIRE_PLATFORM_KEYS: 'k1:AAAA', SUBSTRAT_WIRE_STATE: 'dual' };
      const fresh = mounted();
      const answer = await call(ROUTES[0]!, keyless, undefined, fresh);
      expect(answer.status).toBe(403);
      expect(await answer.text()).toContain('verifies none');
      await call(ROUTES[1]!, keyless, undefined, fresh);
      expect(warned.filter((l) => l.includes('platform-call-unverifiable'))).toHaveLength(1);
      expect(await (await call(ROUTES[0]!, keyed, undefined, fresh)).text()).not.toContain('verifies none');
    } finally {
      console.warn = warn;
    }
  });
});

// The list holds itself for the routes the control plane calls to prune: every `/internal/…prune…` route the host mounts
// is in it, so a route added beside prune-drained cannot be answered to the shared credential alone.
describe('every internal prune route is held to the signed platform call', () => {
  it('lists each one', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const routes = [...source.matchAll(/app\.(?:post|get)\('(\/internal\/[a-z-]*prune[a-z-]*)'/g)].map((m) => m[1]!);
    expect(routes).toEqual(expect.arrayContaining(['/internal/prune-drained', '/internal/prune-report-ack']));
    for (const route of routes) expect(wirePlatformCallOnlyPath(route), route).toBe(true);
  });
});

describe("every one of the broker's staff routes is held to the signed platform call", () => {
  it('lists each one', () => {
    const routes = [...new Set(app.routes.map((r) => r.path).filter((p) => p.startsWith('/internal/broker/')))];
    expect(routes).toEqual(expect.arrayContaining(['/internal/broker/queue', '/internal/broker/move']));
    for (const route of routes) expect(wirePlatformCallOnlyPath(route), route).toBe(true);
  });
});
