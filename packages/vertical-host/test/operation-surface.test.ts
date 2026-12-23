/**
 * The declared operations as data (25d A, scope-facets.md §9): `operationSurfaceOf` states what
 * `mountOperations` reads off the operations, so a script that runs none of an app's code mounts the
 * same surface from JSON. Each request below is answered by a mount over the code and a mount over its
 * surface after a JSON round trip, and the two must agree on everything the caller sees and everything
 * the scope is asked.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from '@substrat-run/contracts';
import { mountOperations } from '../src/operations-routes.js';
import { READS_VERSION } from '../src/reads-route.js';
import { isOperationSurface, operationSurfaceOf } from '../src/operation-surface.js';

const item = z.object({ id: z.string(), text: z.string(), done: z.boolean() });

const operations = {
  // A literal the route pins, a path parameter, a body.
  'shop/add-note': {
    summary: 'Add a note.',
    permission: 'notes:write',
    input: z.object({ entityType: z.literal('order'), orderId: z.string(), note: z.string() }),
    output: z.object({ id: z.string() }),
    http: { method: 'POST', path: '/orders/{orderId}/notes' },
    mcp: { description: 'Write a note on an order.', destructive: false, idempotent: false },
  },
  // A paged read whose query carries a number, a boolean and repeated fields.
  'shop/list-items': {
    summary: 'List items.',
    permission: { key: 'items:read' },
    input: z.object({
      listId: z.string(),
      min: z.number().int().optional(),
      done: z.boolean().optional(),
      tag: z.array(z.string()).optional(),
      size: z.array(z.number()).optional(),
    }),
    output: item,
    paged: { sortKey: 'id', total: true },
    http: { method: 'GET', path: '/lists/{listId}/items' },
  },
  // A read whose output is a pipe: no field walk, on either side.
  'shop/get-item': {
    summary: 'Get an item.',
    permission: 'items:read',
    input: z.object({ itemId: z.string() }),
    output: item.pipe(item.extend({ label: z.string().optional() })),
    http: { method: 'GET', path: '/items/{itemId}' },
    mcp: { images: ['picture'] },
  },
  // Optimistic concurrency.
  'shop/rename-item': {
    summary: 'Rename an item.',
    permission: 'items:write',
    input: z.object({ itemId: z.string(), text: z.string() }),
    concurrency: { over: 'item', idFrom: 'itemId' },
    http: { method: 'PATCH', path: '/items/{itemId}' },
  },
  // A route that waits for the process it starts.
  'shop/review': {
    summary: 'Review an order.',
    permission: 'orders:review',
    input: z.object({ orderId: z.string() }),
    waits: { job: 'review' },
    http: { method: 'POST', path: '/orders/{orderId}/review' },
  },
  // A bigint in a query: no document can state it, so this one has no summary and is no tool.
  'shop/since': { input: z.object({ since: z.bigint().optional() }), http: { method: 'GET', path: '/since' }, mcp: false },
  // No input at all, and one that is no tool.
  'shop/whoami': { summary: 'Who am I.', http: { method: 'GET', path: '/me' }, mcp: false },
  // An input that is not a Zod schema, as several suites declare.
  'shop/plain': { input: {}, http: { method: 'DELETE', path: '/plain/{id}' } },
  // No route: neither form mounts it.
  'shop/in-scope': { summary: 'Composed only.', input: z.object({ a: z.string() }) },
} as const;

type Call = { name: string; input: unknown };

function mounted(surface: Readonly<Record<string, object>> | unknown) {
  const calls: Call[] = [];
  const app = new Hono();
  const table = mountOperations(app, surface as Readonly<Record<string, object>>, async () => ({
    invoke: async (name: string, input: unknown) => {
      calls.push({ name, input });
      if (name === 'shop/list-items') return { entries: [{ id: 'i1', text: 'Milk', done: false }], nextCursor: null, total: 1 };
      return { id: 'x', text: 't', done: true };
    },
    runStatus: async () => null,
    readTogether: async (reads: { id: string; operation: string; input: unknown; pages?: number }[]) => {
      for (const r of reads) calls.push({ name: `together:${r.operation}`, input: { input: r.input, pages: r.pages } });
      return reads.map((r) => ({ id: r.id, value: { id: r.id } }));
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any, { reads: true });
  return { app, calls, table };
}

/** Status, the headers a client reads, and the body, of one request. */
async function seen(app: Hono, path: string, init?: RequestInit) {
  const res = await app.request(path, init);
  const text = await res.text();
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    link: res.headers.get('link'),
    total: res.headers.get('x-total-count'),
    etag: res.headers.get('etag'),
    body: text,
  };
}

const rpc = (method: string, params?: object) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
});

const REQUESTS: [string, RequestInit?][] = [
  ['/api/orders/o1/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entityType: 'other', note: 'hi' }) }],
  ['/api/lists/l1/items?min=3&done=true&tag=a&tag=b&size=1&size=2&limit=5'],
  ['/api/since?since=12'],
  ['/api/lists/l1/items?min=x&done=maybe'],
  ['/api/items/i1'],
  ['/api/items/i1', { method: 'PATCH', headers: { 'content-type': 'application/json', 'if-match': '"v1"' }, body: JSON.stringify({ text: 'Eggs' }) }],
  ['/api/me'],
  ['/api/plain/p1', { method: 'DELETE' }],
  ['/api/reads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: READS_VERSION, reads: [{ id: 'a', operation: 'shop/get-item', input: { itemId: 'i2' } }, { id: 'b', operation: 'shop/list-items', input: { listId: 'l3' } }] }) }],
  ['/api/openapi.json'],
  ['/api/mcp', rpc('tools/list', {})],
  ['/api/mcp', rpc('tools/call', { name: 'shop_list-items', arguments: { listId: 'l2', min: 2, fields: ['text'] } })],
];

describe('the declared operations as data (25d A)', () => {
  const surface = JSON.parse(JSON.stringify(operationSurfaceOf(operations)));

  it('is JSON, and says so', () => {
    expect(isOperationSurface(surface)).toBe(true);
    expect(isOperationSurface(operations)).toBe(false);
    expect(JSON.stringify(surface)).not.toMatch(/_zod/);
  });

  it('mounts the same routes, answers every request the same and asks the scope the same, from JSON', async () => {
    const code = mounted(operations);
    const data = mounted(surface);
    expect(data.table).toEqual(code.table);
    for (const [path, init] of REQUESTS) {
      expect(await seen(data.app, path, init), `${init?.method ?? 'GET'} ${path}`).toEqual(await seen(code.app, path, init));
    }
    expect(data.calls).toEqual(code.calls);
    // The requests reached the scope, typed as the declaration says: what the comparison above holds.
    expect(code.calls).toContainEqual({
      name: 'shop/list-items',
      input: expect.objectContaining({ listId: 'l1', min: 3, done: true, tag: ['a', 'b'], size: [1, 2] }),
    });
    expect(code.calls).toContainEqual({ name: 'shop/since', input: { since: 12n } });
    expect(code.calls.filter((c) => c.name.startsWith('together:'))).toEqual([
      { name: 'together:shop/get-item', input: { input: { itemId: 'i2' }, pages: undefined } },
      { name: 'together:shop/list-items', input: { input: expect.objectContaining({ listId: 'l3' }), pages: 1 } },
    ]);
    expect(code.calls).toContainEqual({ name: 'shop/add-note', input: { entityType: 'order', orderId: 'o1', note: 'hi' } });
  });

  it('serves the document it is given in place of the one the operations derive', async () => {
    const document = { openapi: '3.1.0', info: { title: 'Shop', version: '1' }, paths: {} };
    const { app } = mounted(JSON.parse(JSON.stringify(operationSurfaceOf(operations, { document }))));
    expect(await (await app.request('/api/openapi.json')).json()).toEqual(document);
  });

  it('refuses a surface mounted under another base path than the one it was stated for', () => {
    expect(() => mountOperations(new Hono(), surface, async () => ({}) as never, { basePath: '/v2' })).toThrow(/stated for \/api/);
  });

  it('refuses a surface it cannot read, rather than mounting part of it', () => {
    expect(() => mountOperations(new Hono(), { ...surface, version: 99 }, async () => ({}) as never)).toThrow(/operation surface/);
  });
});
