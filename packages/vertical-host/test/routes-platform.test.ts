/**
 * 25d, alternative A (scope-facets.md §9): the platform's reads a route asks through the door handle
 * (`door.platform.*`). In node, with a fake `fetch` standing for the platform: what is under test is
 * which call the handle makes, for whose tenant and scope, and that the routes cannot change either,
 * name a path, or make the handle send a credential. That the call arrives proven is the egress proof's.
 */
import { describe, expect, it } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { RoutesDoorCalls, ROUTES_FACET_DOOR_BINDING, ROUTES_NODE_HEADER } from '../src/routes-door.js';
import { routesFacetApp } from '../src/routes-facet.js';
import { ROUTES_PLATFORM_CALLS } from '../src/routes-wire.js';

const tenant = tenantId.parse(ulid());
const scope = scopeId.parse(ulid());
const otherTenant = tenantId.parse(ulid());
const otherScope = scopeId.parse(ulid());
const link = ulid();

interface Sent {
  url: string;
  body: Record<string, unknown>;
  headers: Headers;
}
let sent: Sent[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: { bindings: [] } };
const fetchImpl = (async (url: string, init: RequestInit) => {
  sent.push({ url: String(url), body: JSON.parse(String(init.body)), headers: new Headers(init.headers) });
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const handle = (env: object = { CONTROL_PLANE_URL: 'https://cp.example', fetchImpl }) =>
  new RoutesDoorCalls({} as never, env, tenant);

/** A route that forwards whatever call and arguments the test names, as an app's code could. */
const routes = routesFacetApp((app, { door }) => {
  app.post('/call/:name', async (c) => {
    const platform = door.platform as unknown as Record<string, (c: unknown, input?: unknown) => Promise<unknown>>;
    const input: unknown = await c.req.json().catch(() => undefined);
    try {
      return c.json({ ok: await platform[c.req.param('name')]!(c, input) });
    } catch (err) {
      return c.json({ refused: (err as Error).message, code: (err as { code?: string }).code }, 200);
    }
  });
});
const ask = async (name: string, input: unknown, h: object = handle(), asserted = tenant, on = scope) =>
  (
    await routes.request(`/call/${name}`, { method: 'POST', body: JSON.stringify(input ?? null), headers: { [ROUTES_NODE_HEADER]: JSON.stringify({ tenantId: asserted, scopeId: on }) } }, { [ROUTES_FACET_DOOR_BINDING]: h })
  ).json() as Promise<Record<string, unknown>>;

const checkout = {
  provider: 'stripe',
  reference: 'order-17',
  currency: 'SEK',
  lines: [{ name: 'Mug', quantity: 1, unitAmount: '99.50' }],
  successUrl: 'https://shop.example/paid',
  cancelUrl: 'https://shop.example/cart',
};

describe('the platform reads through the door handle (25d A)', () => {
  it.each([
    ['listBindings', { health: true }, '/internal/connections/bindings', { bindings: [] }, { health: true }],
    ['listOwnConnections', undefined, '/internal/connections/bindings', { bindings: [], connections: [] }, { connections: true }],
    ['listConnectLinks', { linkIds: [link] }, '/internal/connections/connect-links/list', { links: [] }, { linkIds: [link] }],
    ['mailInAddress', undefined, '/internal/mail-in/address', { address: null }, { action: 'get' }],
  ])('%s makes its call for the handle\'s tenant and the routed scope, and sends no credential', async (name, input, path, body, rest) => {
    sent = [];
    answer = { status: 200, body };
    const out = await ask(name, input);
    expect(out.refused, JSON.stringify(out)).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`https://cp.example${path}`);
    expect(sent[0]!.body).toEqual({ tenantId: tenant, scopeId: scope, ...rest });
    expect([...sent[0]!.headers.keys()]).toEqual(['content-type']);
  });

  it('the checkout and the sync go to their paths with the order as the routes wrote it', async () => {
    sent = [];
    answer = { status: 409, body: { detail: 'already paid' } };
    expect((await ask('requestCheckout', checkout)).code).toBe('conflict');
    expect(sent[0]!.url).toBe('https://cp.example/internal/connections/checkout');
    expect(sent[0]!.body).toEqual({ tenantId: tenant, scopeId: scope, ...checkout });
    answer = { status: 429, body: {} };
    expect((await ask('syncConnections', { provider: 'stripe', connectionId: ulid() })).code).toBe('rate_limited');
    expect(sent[1]!.url).toBe('https://cp.example/internal/connections/sync');
  });

  it('a call naming a tenant or a scope is refused, and nothing is sent: they are never the routes\' to name', async () => {
    sent = [];
    for (const name of ROUTES_PLATFORM_CALLS) {
      for (const key of ['tenantId', 'scopeId']) {
        const input = { ...(name === 'syncConnections' ? { provider: 'stripe' } : name === 'listConnectLinks' ? { linkIds: [link] } : name === 'requestCheckout' ? checkout : {}), [key]: key === 'tenantId' ? otherTenant : otherScope };
        const out = await ask(name, input);
        expect(out.code, `${name} naming ${key}`).toBe('validation_failed');
      }
    }
    expect(sent).toEqual([]);
  });

  it('the routed tenant the routes assert is not the handle\'s tenant: the call is made for the handle\'s', async () => {
    sent = [];
    answer = { status: 200, body: { address: null } };
    await ask('mailInAddress', undefined, handle(), otherTenant);
    expect(sent[0]!.body.tenantId).toBe(tenant);
  });

  it('only a call of the fixed list is answered, never a path or a url', async () => {
    sent = [];
    for (const name of ['/internal/connections/bind-entity', 'https://evil.example/', 'bindConnectionOnEntity', 'uploadSourceItem', '', 42]) {
      const out = await handle().call({ url: 'https://x.invalid/', method: 'GET', headers: [], scopeId: scope }, 'platform', [name, {}]);
      expect(out.ok, String(name)).toBe(false);
    }
    expect(sent).toEqual([]);
  });

  it('arguments past the bound are refused as too large before they are read, and a host with no platform address says so', async () => {
    sent = [];
    // A free string every schema leaves long (here a return url) is bounded by the schema too; the size is judged first,
    // so the refusal says "too large", which is what is red if the bound goes (the schema's own refusal reads otherwise).
    const huge = await ask('requestCheckout', { ...checkout, successUrl: `https://shop.example/${'a'.repeat(70_000)}` });
    expect(huge).toMatchObject({ code: 'validation_failed', refused: expect.stringContaining('too large') });
    // Under the bound, the schema's own limit refuses it.
    const url = (n: number) => `https://shop.example/${'a'.repeat(n - 'https://shop.example/'.length)}`;
    const long = await ask('requestCheckout', { ...checkout, successUrl: url(5001) });
    expect(long).toMatchObject({ code: 'validation_failed', refused: expect.stringContaining('not what it takes') });
    expect(sent).toEqual([]);
    // A request at every maximum the schema allows is still under the size bound, so it is sent, not refused as too large.
    answer = { status: 200, body: { connectionId: ulid(), checkoutId: 'c', url: 'https://pay.example/c', expiresAt: '2026-12-24T12:00:00.000Z', live: false } };
    const atMaxima = {
      ...checkout,
      reference: 'r'.repeat(200),
      lines: Array.from({ length: 100 }, () => ({ name: 'n'.repeat(250), quantity: 10_000, unitAmount: '1'.repeat(32) })),
      successUrl: url(5000),
      cancelUrl: url(5000),
      customerEmail: `${'a'.repeat(64)}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(59)}.example`,
    };
    expect(JSON.stringify(atMaxima).length).toBeLessThan(64 * 1024);
    expect((await ask('requestCheckout', atMaxima)).refused).toBeUndefined();
    expect(sent).toHaveLength(1);
    const none = await ask('mailInAddress', undefined, handle({}));
    expect(none).toMatchObject({ code: 'unavailable', refused: expect.stringContaining('no address for the platform') });
  });

  it('a host older than the call answers that it is not available, not a failure of the routes', async () => {
    const older = { ...handle(), call: async () => ({ ok: false, failure: { code: 'validation_failed', message: "routes door: no verb 'platform'" } }) };
    const out = await ask('mailInAddress', undefined, older as never);
    expect(out).toMatchObject({ code: 'unavailable', refused: expect.stringContaining('not available on this host yet') });
  });
});
