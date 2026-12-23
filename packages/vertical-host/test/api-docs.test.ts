import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { moduleId, z } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import { mountOperations } from '../src/operations-routes.js';

function appWithDocs() {
  const app = new Hono();
  mountOperations(app, {}, async () => { throw new Error('docs must not resolve a scope'); }, { mcp: false });
  app.all('/api/*', (c) => c.json({ error: 'unknown route' }, 404));
  return app;
}

/** The page's script, run against a fetch that answers each document path as given (404 if not). */
async function browser(statusCode: number, content: unknown, events?: { status: number; content: unknown } | 'hangs') {
  const html = await (await appWithDocs().request('/api/docs')).text();
  const status = { textContent: '', append: vi.fn(), remove: vi.fn() };
  const answer = (code: number, body: unknown) => ({ status: code, ok: code === 200, json: async () => body });
  const fetch = vi.fn(async (path: string) =>
    path === './openapi.json'
      ? answer(statusCode, content)
      : events === 'hangs'
        ? new Promise(() => {})
        : events ? answer(events.status, events.content) : answer(404, {}),
  );
  // The page's bound on the event contract: no real wait. A hanging contract times out at once;
  // otherwise the timer never fires, so a contract that answers is always the one raced.
  const setTimeout = (fire: () => void) => { if (events === 'hangs') fire(); return 0; };
  const createApiReference = vi.fn();
  const document = { getElementById: () => status, createElement: () => ({ href: '', textContent: '' }) };
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeDefined();
  await runInNewContext(script!, { document, fetch, setTimeout, clearTimeout: () => {}, window: { Scalar: true }, Scalar: { createApiReference }, Error });
  return { status, fetch, createApiReference };
}

describe('automatic API reference', () => {
  it('keeps the renderer out of startup', () => {
    // A static import puts its source on every vertical's heap for the worker's life (about a
    // fifth of the startup budget), whether or not anyone opens the docs page.
    const source = readFileSync(new URL('../src/api-docs.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^import .*docs-renderer\.generated/m);
    expect(source).toMatch(/await import\('\.\/docs-renderer\.generated\.js'\)/);
  });

  it('serves the page and its real renderer before an app API catch-all', async () => {
    const app = appWithDocs();
    const page = await app.request('/api/docs');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('src="./docs/renderer.js"');
    const renderer = await app.request('/api/docs/renderer.js');
    expect(renderer.status).toBe(200);
    expect(renderer.headers.get('content-type')).toContain('text/javascript');
    // Unpacked from the gzip the generated module carries: byte for byte the pinned renderer.
    expect(await renderer.text()).toBe(readFileSync(new URL('../node_modules/@scalar/api-reference/dist/browser/standalone.js', import.meta.url), 'utf8'));
    expect((await app.request('/api/missing')).status).toBe(404);
  });

  it('renders the app specification with its existing session and no proxy', async () => {
    const spec = { openapi: '3.1.0', paths: {} };
    const b = await browser(200, spec);
    // Beside the page, under the API prefix a dev proxy and a hosted worker-first route both carry.
    expect(b.fetch).toHaveBeenCalledWith('./openapi.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    expect(b.fetch).toHaveBeenCalledWith('./asyncapi.json', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    // No event contract (a 404): the HTTP reference is the whole page, as before #3691.
    expect(b.createApiReference).toHaveBeenCalledWith('#app', { content: spec, hideClientButton: true });
    expect(b.status.remove).toHaveBeenCalled();
  });

  it('offers the event contract beside the HTTP reference as one reference with a switch', async () => {
    const spec = { openapi: '3.1.0', paths: {} };
    const contract = { asyncapi: '3.0.0', channels: { 'shop.bike-registered': {} } };
    const b = await browser(200, spec, { status: 200, content: contract });
    expect(b.createApiReference).toHaveBeenCalledWith('#app', {
      sources: [
        { title: 'HTTP API', slug: 'http', content: spec, default: true },
        { title: 'Events', slug: 'events', content: contract },
      ],
      hideClientButton: true,
    });
  });

  it.each([
    ['refused', { status: 403, content: {} }],
    ['not a contract', { status: 200, content: { openapi: '3.1.0' } }],
    ['without channels', { status: 200, content: { asyncapi: '3.0.0', channels: {} } }],
    ['never answered', 'hangs' as const],
  ])('renders the HTTP reference alone when the event contract is %s', async (_, events) => {
    const spec = { openapi: '3.1.0', paths: {} };
    const b = await browser(200, spec, events);
    expect(b.createApiReference).toHaveBeenCalledWith('#app', { content: spec, hideClientButton: true });
  });

  it.each([401, 403, 404, 500])('shows a useful message when the spec responds %i', async (code) => {
    const b = await browser(code, {});
    expect(b.createApiReference).not.toHaveBeenCalled();
    expect(b.status.textContent).toMatch(/Sign in|cannot access|not made/);
  });

  it.each([{}, null])('explains an invalid document (%s) instead of rendering it', async (content) => {
    const b = await browser(200, content);
    expect(b.status.textContent).toContain('did not return an OpenAPI');
    expect(b.createApiReference).not.toHaveBeenCalled();
  });

  it('mounts once under a Hono base path with a relative renderer URL', async () => {
    const app = new Hono().basePath('/v1');
    const unused = async () => { throw new Error('unused'); };
    mountOperations(app, {}, unused, { mcp: false });
    mountOperations(app, {}, unused, { mcp: false });
    expect(app.routes.filter((r) => r.path === '/v1/api/docs')).toHaveLength(1);
    expect((await app.request('/v1/api/docs')).status).toBe(200);
    expect((await app.request('/v1/api/docs/renderer.js')).status).toBe(200);
  });

  it('serves the operations it mounts as the document, through the app door', async () => {
    const operations = {
      'shop/get-bike': {
        summary: 'Read one bike.',
        input: z.object({ bikeId: z.string() }),
        http: { method: 'GET', path: '/bikes/{bikeId}' },
      },
      // Not mounted, so not documented: the document describes the routes that exist.
      'shop/unrouted': { summary: 'Reachable through /api/invoke only.', input: z.object({}) },
    };
    const app = new Hono();
    mountOperations(app, operations, async (c) => {
      if (c.req.header('cookie') !== 'sb_session=yes') throw new HTTPException(401, { message: 'unauthorized' });
      return {} as ScopeStub;
    }, { mcp: false, docs: { info: { title: 'Bike shop', version: '1.2.0' } } });

    expect((await app.request('/api/openapi.json')).status).toBe(401);
    const act = `Bearer x.${btoa(JSON.stringify({ act: { sub: 'agent' } }))}.y`;
    expect((await app.request('/api/openapi.json', { headers: { cookie: 'sb_session=yes', authorization: act } })).status).toBe(401);
    const response = await app.request('/api/openapi.json', { headers: { cookie: 'sb_session=yes' } });
    expect(response.status).toBe(200);
    const document = (await response.json()) as { info: unknown; paths: Record<string, Record<string, { summary: string }>> };
    expect(document.info).toEqual({ title: 'Bike shop', version: '1.2.0' });
    expect(Object.keys(document.paths)).toEqual(['/api/bikes/{bikeId}']);
    expect(document.paths['/api/bikes/{bikeId}']?.['get']?.summary).toBe('Read one bike.');
  });

  it('serves the event contract of the modules it is handed, through the same door', async () => {
    const operations = { 'shop/get-bike': { summary: 'Read one bike.', input: z.object({ bikeId: z.string() }), http: { method: 'GET', path: '/bikes/{bikeId}' } } };
    const shop = {
      manifest: {
        id: moduleId.parse('shop'), version: '1.2.0',
        events: { emits: [{ type: 'shop.bike-registered', schemaVersion: 1 }], consumes: [{ type: 'shop.order-paid', schemaVersion: 1 }] },
      },
      emittedPayloads: [{ type: 'shop.bike-registered', schemaVersion: 1, payload: z.object({ bikeId: z.string(), label: z.string() }) }],
    };
    const signedIn = async (c: Context) => {
      if (c.req.header('cookie') !== 'sb_session=yes') throw new HTTPException(401, { message: 'unauthorized' });
      return {} as ScopeStub;
    };
    const app = new Hono();
    mountOperations(app, operations, signedIn, { mcp: false, docs: { info: { title: 'Bike shop', version: '1.2.0' }, modules: [shop] } });

    expect((await app.request('/api/asyncapi.json')).status).toBe(401);
    const act = `Bearer x.${btoa(JSON.stringify({ act: { sub: 'agent' } }))}.y`;
    expect((await app.request('/api/asyncapi.json', { headers: { cookie: 'sb_session=yes', authorization: act } })).status).toBe(401);
    const response = await app.request('/api/asyncapi.json', { headers: { cookie: 'sb_session=yes' } });
    expect(response.status).toBe(200);
    const contract = (await response.json()) as {
      asyncapi: string; info: { title: string; version: string };
      channels: Record<string, { messages: Record<string, { payload?: { properties?: Record<string, unknown> } }> }>;
      operations: Record<string, { action: string }>;
    };
    expect(contract.asyncapi).toBe('3.0.0');
    // Named for the HTTP document it is offered beside.
    expect(contract.info).toMatchObject({ title: 'Bike shop events', version: '1.2.0' });
    expect(Object.keys(contract.channels['shop.bike-registered']!.messages['shop.bike-registered.v1']!.payload!.properties!)).toEqual(['bikeId', 'label']);
    expect(Object.values(contract.operations).map((o) => o.action).sort()).toEqual(['receive', 'send']);

    // Modules that send and receive nothing have no contract; a mount handed none has no route.
    const quiet = new Hono();
    mountOperations(quiet, {}, signedIn, { mcp: false, docs: { modules: [{ manifest: { id: moduleId.parse('q'), version: '1', events: { emits: [], consumes: [] } } }] } });
    expect((await quiet.request('/api/asyncapi.json', { headers: { cookie: 'sb_session=yes' } })).status).toBe(404);
    const none = new Hono();
    mountOperations(none, {}, signedIn, { mcp: false });
    expect(none.routes.some((r) => r.path === '/api/asyncapi.json')).toBe(false);
  });

  it("names the event contract from the HTTP document the app's own route serves", async () => {
    const app = new Hono();
    app.get('/api/openapi.json', (c) => c.json({ openapi: '3.1.0', info: { title: 'Own', version: '1' }, paths: {} }));
    const shop = { manifest: { id: moduleId.parse('shop'), version: '9.9.9', events: { emits: [{ type: 'shop.sold', schemaVersion: 1 }], consumes: [] } } };
    mountOperations(app, {}, async () => ({}) as ScopeStub, { mcp: false, docs: { modules: [shop] } });
    const contract = (await (await app.request('/api/asyncapi.json')).json()) as { info: { title: string; version: string } };
    expect(contract.info).toMatchObject({ title: 'Own events', version: '1' });
  });

  it('preserves an existing app reference and supports opting out', async () => {
    const app = new Hono();
    app.get('/api/docs', (c) => c.text('custom reference'));
    mountOperations(app, {}, async () => { throw new Error('unused'); }, { mcp: false });
    expect(await (await app.request('/api/docs')).text()).toBe('custom reference');
    const off = new Hono();
    mountOperations(off, {}, async () => { throw new Error('unused'); }, { mcp: false, docs: false });
    expect((await off.request('/api/docs')).status).toBe(404);
    expect((await off.request('/api/openapi.json')).status).toBe(404);
  });

  it("serves a document the vertical already builds, or the route it registered first", async () => {
    const own = { openapi: '3.1.0', info: { title: 'Own', version: '1' }, paths: {} };
    const given = new Hono();
    mountOperations(given, {}, async () => ({}) as ScopeStub, { mcp: false, docs: { document: own } });
    expect(await (await given.request('/api/openapi.json')).json()).toEqual(own);
    const first = new Hono();
    first.get('/api/openapi.json', (c) => c.json({ registered: 'first' }));
    mountOperations(first, {}, async () => ({}) as ScopeStub, { mcp: false });
    expect(await (await first.request('/api/openapi.json')).json()).toEqual({ registered: 'first' });
  });
});
