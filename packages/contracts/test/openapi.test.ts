/**
 * How the emitted document describes a CALL (#830).
 *
 * The builder used to emit `requestBody` for every operation that declared an
 * input, whatever the verb. On a `GET` that describes a call nobody can make —
 * `mountOperations` never reads a body there — and it left the fields that DO
 * work undocumented: a paged read showed `limit`/`cursor` twice (once as
 * parameters, once inside the body) while `q`, `status` and the rest appeared
 * only as body properties. A client generated from that document could not
 * discover the filters, and the one calling convention that works never appeared.
 *
 * These hold the document to the router's own rule — `takesBody = POST | PUT |
 * PATCH` — because a document derived from the same model as the router and
 * disagreeing with it is worse than no document.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiCatalogFrom, buildOpenApiDocument } from '../src/openapi.js';

interface TreeNode {
  id: string;
  children: TreeNode[];
}
const treeNode: z.ZodType<TreeNode> = z.lazy(() => z.object({ id: z.string(), children: z.array(treeNode) }));

const doc = buildOpenApiDocument({ title: 'Test', version: '1.0.0' }, {
  // The shape #830 was filed from: a paged list whose filters are input fields.
  'customer/list': {
    summary: 'List customers',
    input: z.object({
      limit: z.number().int().optional(),
      cursor: z.string().optional(),
      q: z.string().optional(),
      status: z.enum(['active', 'archived']).optional(),
    }),
    output: z.object({ id: z.string() }),
    paged: { sortKey: 'id' },
    http: { method: 'GET', path: '/customers' },
  },
  // A search route (#827): no path parameters, not paged — so before this fix
  // NOTHING at all appeared in `parameters`.
  'customer/search': {
    summary: 'Find customers',
    input: z.object({ q: z.string().min(2), limit: z.number().int().optional() }),
    output: z.object({ id: z.string() }),
    http: { method: 'GET', path: '/customers/search' },
  },
  'customer/get': {
    summary: 'One customer',
    input: z.object({ customerId: z.string() }),
    output: z.object({ id: z.string() }),
    http: { method: 'GET', path: '/customers/{customerId}' },
  },
  'customer/archive': {
    summary: 'Archive',
    input: z.object({ customerId: z.string(), reason: z.string().optional() }),
    http: { method: 'DELETE', path: '/customers/{customerId}' },
  },
  'customer/create': {
    summary: 'Register a customer',
    input: z.object({ name: z.string() }),
    status: 201,
    http: { method: 'POST', path: '/customers' },
  },
  // A declared route answering more than one success status (#2170): an accept still landing.
  'customer/accept': {
    summary: 'Accept',
    output: z.object({ pending: z.boolean() }),
    statuses: [200, 202],
    http: { method: 'POST', path: '/customers/accept' },
  },
  // A declared route's response header (#2170): a log page's `incomplete` flag.
  'customer/logs': {
    summary: 'Log lines',
    output: z.object({ lines: z.array(z.string()) }),
    responseHeaders: ['x-incomplete'],
    http: { method: 'GET', path: '/customers/logs' },
  },
  // A declared route called before sign-in (#2170): an invite preview.
  'customer/preview': {
    summary: 'Preview',
    output: z.object({ email: z.string() }),
    anonymous: true,
    http: { method: 'GET', path: '/customers/preview' },
  },
  // A recursive output (#2170): the dashboard's effects tree.
  'customer/tree': {
    summary: 'A tree',
    output: z.object({ root: treeNode }),
    http: { method: 'GET', path: '/customers/tree' },
  },
  // …and one whose output IS the recursive schema, which Zod refers back to as plain `#`.
  'customer/subtree': {
    summary: 'A subtree',
    output: treeNode,
    http: { method: 'GET', path: '/customers/subtree' },
  },
  // A literal the ROUTE supplies (`mountOperations` pins it and overrides the caller).
  'customer/pinned': {
    summary: 'Pinned',
    input: z.object({ entityType: z.literal('customer'), entityId: z.string() }),
    http: { method: 'GET', path: '/pinned' },
  },
  // #116: opted OUT of request idempotency — its response is a credential.
  'customer/mint-token': {
    summary: 'Mint a token',
    input: z.object({ customerId: z.string() }),
    idempotency: false,
    http: { method: 'POST', path: '/customers/{customerId}/token' },
  },
  // No `http`: the platform's own invoke convention, which IS a POST with a body.
  'customer/invoke-only': {
    summary: 'Invoke convention',
    input: z.object({ anything: z.string() }),
  },
} as never) as Record<string, any>;

const op = (url: string, verb: string) => doc.paths[url][verb];
const paramNames = (url: string, verb: string): string[] =>
  ((op(url, verb).parameters ?? []) as { name: string }[]).map((p) => p.name);
const param = (url: string, verb: string, name: string) =>
  ((op(url, verb).parameters ?? []) as Record<string, any>[]).find((p) => p['name'] === name);

describe('a read documents its query string', () => {
  it('emits every declared input field as a query parameter', () => {
    expect(paramNames('/api/customers', 'get')).toEqual(
      expect.arrayContaining(['q', 'status', 'limit', 'cursor', 'order']),
    );
  });

  it('carries no requestBody — the mount never reads one on a GET', () => {
    expect(op('/api/customers', 'get').requestBody).toBeUndefined();
    expect(op('/api/customers/search', 'get').requestBody).toBeUndefined();
  });

  /** The wart #823 acknowledged: `limit`/`cursor` are declared AND added here. */
  it('names each parameter exactly once', () => {
    const names = paramNames('/api/customers', 'get');
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps the paged trio the platform writes, not the operation restatement', () => {
    // The platform's own `limit` carries the documented bounds; the operation's
    // bare `z.number()` would have overwritten them with nothing.
    expect(param('/api/customers', 'get', 'limit')?.['schema']).toMatchObject({ maximum: 200 });
    expect(param('/api/customers', 'get', 'cursor')?.['description']).toContain('nextCursor');
  });

  it('carries each field schema, so a client can generate a typed call', () => {
    expect(param('/api/customers', 'get', 'status')?.['schema']).toMatchObject({
      enum: ['active', 'archived'],
    });
  });

  it('marks a required field required, and an optional one not', () => {
    expect(param('/api/customers/search', 'get', 'q')?.['required']).toBe(true);
    expect(param('/api/customers/search', 'get', 'limit')?.['required']).toBe(false);
  });

  it('documents a search route at all — it has no path params and is not paged', () => {
    expect(paramNames('/api/customers/search', 'get')).toEqual(['q', 'limit']);
  });

  it('does not restate a path parameter as a query parameter', () => {
    const names = paramNames('/api/customers/{customerId}', 'get');
    expect(names.filter((n) => n === 'customerId')).toHaveLength(1);
    expect(param('/api/customers/{customerId}', 'get', 'customerId')?.['in']).toBe('path');
  });

  it('treats DELETE as a read-shaped call, the way the mount does', () => {
    expect(op('/api/customers/{customerId}', 'delete').requestBody).toBeUndefined();
    expect(param('/api/customers/{customerId}', 'delete', 'reason')?.['in']).toBe('query');
  });

  /**
   * A single-valued literal is the model's statement, not the caller's choice —
   * the route pins it and overrides whatever arrived, so documenting it as a
   * parameter invites a client to send a value that cannot matter.
   */
  it('omits a field the route pins', () => {
    expect(paramNames('/api/pinned', 'get')).toEqual(['entityId']);
  });
});

describe('a paged read documents its walk (#829)', () => {
  const paged = buildOpenApiDocument({ title: 'Test', version: '1.0.0' }, {
    'customer/list': {
      summary: 'List customers',
      input: z.object({ limit: z.number().int().optional(), cursor: z.string().optional() }),
      output: z.object({ id: z.string(), name: z.string() }),
      paged: { sortKey: 'id', total: true },
      http: { method: 'GET', path: '/customers' },
    },
    'customer/list-untotalled': {
      summary: 'List customers',
      output: z.object({ id: z.string() }),
      paged: { sortKey: 'id' },
      http: { method: 'GET', path: '/customers/plain' },
    },
  } as never) as Record<string, any>;
  const ok = (url: string) => paged.paths[url].get.responses['200'];

  /**
   * The body is the entries. Wrapping it renamed a live endpoint's response, which
   * made adopting paging a break for consumers a vertical cannot see — and was
   * impossible for a list whose published shape was a bare array.
   */
  it('describes the body as an array of the declared entry', () => {
    expect(ok('/api/customers').content['application/json'].schema).toMatchObject({
      type: 'array',
      items: { properties: { id: {}, name: {} } },
    });
  });

  it('documents the Link header, so the walk is discoverable', () => {
    const link = ok('/api/customers').headers.Link;
    expect(link.schema).toEqual({ type: 'string' });
    expect(link.description).toContain('rel="next"');
    expect(link.description).toMatch(/absent/i);
  });

  it('documents the total only when the operation asked for one', () => {
    expect(ok('/api/customers').headers['X-Total-Count']).toBeDefined();
    expect(ok('/api/customers/plain').headers['X-Total-Count']).toBeUndefined();
    expect(ok('/api/customers/plain').headers.Link).toBeDefined();
  });

  it('says the total counts the filtered set, which is the mistake worth naming', () => {
    expect(ok('/api/customers').headers['X-Total-Count'].description).toMatch(/never the whole table/);
  });

  it('adds no headers to a read that is not paged', () => {
    expect(op('/api/customers/search', 'get').responses['200'].headers).toBeUndefined();
  });
});

describe('a write is untouched', () => {
  it('still documents its body, and adds no query parameters', () => {
    const post = op('/api/customers', 'post');
    expect(Object.keys(post.requestBody.content['application/json'].schema.properties)).toEqual([
      'name',
    ]);
    // The paging vocabulary is a READ's, and a write gains none of it. What a
    // write does carry is the retry token (#116) — a header, never a query
    // parameter, so this assertion says which kind rather than "none".
    const params = (post.parameters ?? []) as { in: string; name: string }[];
    expect(params.filter((p) => p.in === 'query')).toEqual([]);
    expect(params.map((p) => p.name)).toEqual(['Idempotency-Key']);
  });

  it('documents the retry token on every write, and not on a read (#116)', () => {
    const names = (path: string, verb: string) =>
      ((op(path, verb).parameters ?? []) as { name: string }[]).map((p) => p.name);
    // Every unsafe method, including the one whose input is all path parameters:
    // a client that has to work out WHICH writes are retryable assumes none are.
    expect(names('/api/customers', 'post')).toContain('Idempotency-Key');
    expect(names('/api/customers/{customerId}', 'delete')).toContain('Idempotency-Key');
    // Never on a read. A GET is already idempotent, and honouring the header
    // there would mean serving a recorded BODY for a read.
    expect(names('/api/customers/{customerId}', 'get')).not.toContain('Idempotency-Key');
    expect(names('/api/customers', 'get')).not.toContain('Idempotency-Key');
  });

  it('omits the retry token from an operation that declared out (#116)', () => {
    const names = ((op('/api/customers/{customerId}/token', 'post').parameters ?? []) as {
      name: string;
    }[]).map((p) => p.name);
    // A header documented where it is refused is worse than one documented
    // nowhere: a client reads it and builds a retry it does not have.
    expect(names).not.toContain('Idempotency-Key');
  });

  it('documents a declared route surface truthfully: status, headers, recursive refs, security (#2170)', () => {
    expect(Object.keys(op('/api/customers', 'post').responses)).toContain('201');
    expect(op('/api/customers', 'post').responses['200']).toBeUndefined();
    const accept = op('/api/customers/accept', 'post').responses;
    expect(accept['200']).toHaveProperty('content');
    expect(accept['202']).toEqual(accept['200']);
    expect(Object.keys(op('/api/customers/logs', 'get').responses['200'].headers)).toEqual(['x-incomplete']);

    // A recursive schema's refs resolve from the document root, where OpenAPI reads `#`.
    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g)!.map((r) => r.slice(8, -1));
    for (const ref of refs) {
      const target = ref.slice(2).split('/').reduce((at: any, key) => at?.[key], doc);
      expect(target, ref).toBeDefined();
    }
    expect(refs.some((r) => r.startsWith('#/components/schemas/customer-tree.'))).toBe(true);

    // The security block is the vertical default unless the caller names its own.
    expect(doc.security).toEqual([{ session: [] }, { bearer: [] }]);
    // …and an anonymous route lifts it for itself alone.
    expect(op('/api/customers/preview', 'get').security).toEqual([]);
    expect(op('/api/customers/logs', 'get').security).toBeUndefined();
    const cookieOnly = buildOpenApiDocument({ title: 'T', version: '1' }, {}, {
      schemes: { session: { type: 'apiKey', in: 'cookie', name: 'sb_session' } },
      requirement: [{ session: [] }],
    }) as Record<string, any>;
    expect(cookieOnly.security).toEqual([{ session: [] }]);
    expect(Object.keys(cookieOnly.components.securitySchemes)).toEqual(['session']);
  });

  it('keeps the invoke convention a POST with a body', () => {
    const invoke = op('/api/op/customer/invoke-only', 'post');
    expect(invoke.requestBody).toBeDefined();
  });
});

describe('determinism', () => {
  it('stays byte-identical across builds, so api-diff can gate it', () => {
    const again = buildOpenApiDocument({ title: 'Test', version: '1.0.0' }, {
      'customer/list': {
        summary: 'List customers',
        input: z.object({
          limit: z.number().int().optional(),
          cursor: z.string().optional(),
          q: z.string().optional(),
          status: z.enum(['active', 'archived']).optional(),
        }),
        output: z.object({ id: z.string() }),
        paged: { sortKey: 'id' },
        http: { method: 'GET', path: '/customers' },
      },
    } as never);
    expect(JSON.stringify(again)).toBe(
      JSON.stringify(
        buildOpenApiDocument({ title: 'Test', version: '1.0.0' }, {
          'customer/list': {
            summary: 'List customers',
            input: z.object({
              limit: z.number().int().optional(),
              cursor: z.string().optional(),
              q: z.string().optional(),
              status: z.enum(['active', 'archived']).optional(),
            }),
            output: z.object({ id: z.string() }),
            paged: { sortKey: 'id' },
            http: { method: 'GET', path: '/customers' },
          },
        } as never),
      ),
    );
  });
});

/**
 * A path parameter carries the schema of the input field it fills (#1870).
 *
 * `mountOperations` writes the path value over that field and then parses the input,
 * so a pattern the field declares is enforced on the path. The builder used to emit
 * `{ type: 'string' }` for every path parameter — so on a GET, where there is no body,
 * the constraint appeared nowhere in the document at all.
 */
describe('a path parameter documents the field it fills (#1870)', () => {
  const sourceKey = z.string().regex(/^[a-z][a-z0-9-]*$/);
  const paths = (
    buildOpenApiDocument({ title: 'Test', version: '1.0.0' }, {
      'source/runs': {
        summary: 'List runs',
        input: z.object({ sourceKey }),
        http: { method: 'GET', path: '/sources/{sourceKey}/runs' },
      },
      'source/receive': {
        summary: 'Receive a run',
        input: z.object({ sourceKey, filename: z.string() }),
        http: { method: 'POST', path: '/sources/{sourceKey}/runs' },
      },
      'page/at': {
        summary: 'A page by number',
        input: z.object({ n: z.number().int() }),
        http: { method: 'GET', path: '/pages/{n}' },
      },
      'page/undeclared': {
        summary: 'A path parameter no input field names',
        input: z.object({}),
        http: { method: 'GET', path: '/things/{thingId}' },
      },
    } as never) as Record<string, any>
  ).paths;
  const pathSchema = (url: string, verb: string, name: string) =>
    (paths[url][verb].parameters as Record<string, any>[]).find((p) => p['in'] === 'path' && p['name'] === name)?.[
      'schema'
    ];

  it('carries the field pattern on a read, which has no body to carry it', () => {
    expect(pathSchema('/api/sources/{sourceKey}/runs', 'get', 'sourceKey')).toEqual({
      type: 'string',
      pattern: '^[a-z][a-z0-9-]*$',
    });
  });

  it('carries it on a write too, beside the body', () => {
    expect(pathSchema('/api/sources/{sourceKey}/runs', 'post', 'sourceKey')).toEqual({
      type: 'string',
      pattern: '^[a-z][a-z0-9-]*$',
    });
  });

  it('keeps a plain string for a field that is not one — a path segment is text', () => {
    expect(pathSchema('/api/pages/{n}', 'get', 'n')).toEqual({ type: 'string' });
  });

  it('keeps a plain string when no input field names the parameter', () => {
    expect(pathSchema('/api/things/{thingId}', 'get', 'thingId')).toEqual({ type: 'string' });
  });
});

describe('a route declared to wait documents both answers (D-90)', () => {
  type Op = { parameters?: { name: string; in: string }[]; responses: Record<string, any> };
  const waiting = buildOpenApiDocument(
    { title: 'Test', version: '1.0.0' },
    apiCatalogFrom({
      'doc/review': {
        summary: 'Review a document',
        input: z.object({ docId: z.string() }),
        output: z.object({ docId: z.string() }),
        http: { method: 'POST', path: '/docs/{docId}/review' },
        waits: { job: 'review' },
      },
    }),
  ) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
  const op = waiting.paths['/api/docs/{docId}/review']!['post']!;
  const result = { type: 'object', properties: { docId: { type: 'string' } } };

  it('answers its result inside the outcome, 200 beside the run and 202 with where to follow it', () => {
    expect(op.responses['200'].content['application/json'].schema).toMatchObject({
      properties: { outcome: { const: 'done' }, result, run: { oneOf: [{ $ref: '#/components/schemas/RunStatus' }, { type: 'null' }] } },
    });
    expect(op.responses['202']).toMatchObject({
      headers: { Location: expect.anything() },
      content: { 'application/json': { schema: { properties: { outcome: { const: 'accepted' }, handle: { type: 'string' }, result } } } },
    });
    expect(op.parameters?.find((p) => p.name === 'Prefer')).toMatchObject({ in: 'header' });
  });

  it('documents the status address once, and nothing of it in a document where no route waits', () => {
    expect(waiting.paths['/api/runs/{runId}']!['get']!.responses['200'].content['application/json'].schema).toEqual({
      $ref: '#/components/schemas/RunStatus',
    });
    expect(waiting.components.schemas['RunStatus']).toMatchObject({ required: ['id', 'job', 'status', 'startedAt', 'endedAt'] });
    const plain = JSON.stringify(doc);
    expect(plain).not.toContain('RunStatus');
    expect(plain).not.toContain('/api/runs/');
    expect(plain).not.toContain('"Prefer"');
  });
});
