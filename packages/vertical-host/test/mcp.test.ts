/**
 * Does the derived MCP surface behave like a server a real client can drive?
 *
 * Driven through a real Hono app with `app.request` and real JSON-RPC envelopes, for
 * the reason the route-table suite gives: a derivation nothing drives proves nothing.
 * The assertions that matter are the ones a hand-rolled protocol gets wrong — the
 * authentication/authorization split, the page trio an MCP call has no query string
 * for, and a pinned field a caller must not be able to edit.
 */
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z, LIST_PAGE_DEFAULT, LIST_PAGE_MAX, FIELD_COVERAGE_HEADER } from '@substrat-run/contracts';
import { PermissionDenied } from '@substrat-run/kernel';
import { INVOCATION_RECORD_KEY, type InvocationRecord } from '../src/invocation-log.js';
import { ARMED, ENV, quietly, routed, stampInto } from './routed.js';
import { mountOperations } from '../src/operations-routes.js';
import { mcpToolsOf, mcpToolName, setMcpDelegation, type McpDelegation } from '../src/mcp.js';

const operations = {
  'todo/my-lists': { summary: 'Every list you can see', http: { method: 'GET', path: '/lists' } },
  'todo/create-list': {
    summary: 'Start a list',
    input: z.object({ title: z.string() }),
    http: { method: 'POST', path: '/lists' },
  },
  'todo/delete-list': {
    summary: 'Throw a list away',
    input: z.object({ listId: z.string() }),
    http: { method: 'DELETE', path: '/lists/{listId}' },
  },
  'todo/list-items': {
    summary: 'The items on a list',
    input: z.object({ listId: z.string() }),
    paged: { sortKey: 'id', total: true },
    http: { method: 'GET', path: '/lists/{listId}/items' },
  },
  'todo/pinned': {
    summary: 'Note against a workorder',
    input: z.object({ entityType: z.literal('workorder'), entityId: z.string(), note: z.string() }),
    http: { method: 'POST', path: '/workorders/{entityId}/notes' },
  },
  /** No `http` — a composed engine's in-scope operation. Never a route, never a tool. */
  'todo/in-scope-only': { summary: 'Composed by call', input: z.object({ x: z.string() }) },
  /** Reachable over HTTP because a connector posts to it; noise in a tool list. */
  'todo/record-answer': {
    summary: 'Record what the model said',
    mcp: false,
    input: z.object({ turnId: z.string() }),
    http: { method: 'POST', path: '/turns' },
  },
  'todo/described': {
    summary: 'Search',
    mcp: { description: 'Search the knowledge base. Use before answering any question.' },
    input: z.object({ q: z.string() }),
    http: { method: 'GET', path: '/search' },
  },
} as const;

/** A mounted app plus what the stub was asked to invoke. */
function harness(opts: { invoke?: (name: string, input: unknown) => unknown; resolve?: () => void } = {}) {
  const calls: { name: string; input: unknown }[] = [];
  const app = new Hono();
  mountOperations(app, operations, async () => {
    opts.resolve?.();
    return {
      invoke: async (name: string, input: unknown) => {
        calls.push({ name, input });
        return opts.invoke ? opts.invoke(name, input) : { ok: true };
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
  });
  return { app, calls };
}

/** What every record of an unpinned tool call says of the request itself (#4841). */
const MCP_LINE = { protocolVersion: null, method: 'tools/call', errorCode: null };

/** One JSON-RPC round trip against the mounted endpoint. */
async function rpc(app: Hono, method: string, params?: unknown, id: number | string | null = 1) {
  const res = await app.request('/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
  });
  return { status: res.status, body: res.status === 202 ? null : ((await res.json()) as any) };
}

describe('the tool list is derived, not declared', () => {
  it('renders one tool per operation that declares http', () => {
    const names = mcpToolsOf(operations).map((t) => t.operation);
    expect(names).toContain('todo/create-list');
    // No `http` ⇒ no route ⇒ no tool. The same boundary the route table draws.
    expect(names).not.toContain('todo/in-scope-only');
  });

  it('honours `mcp: false` as never-a-tool-for-anyone', () => {
    const names = mcpToolsOf(operations).map((t) => t.operation);
    expect(names).not.toContain('todo/record-answer');
  });

  it('makes an operation name client-safe, and refuses a collision', () => {
    // Only the separator moves — a hyphen is already client-safe and stays.
    expect(mcpToolName('ticket0/get-desk')).toBe('ticket0_get-desk');
    expect(() =>
      mcpToolsOf({
        'a/b': { http: { method: 'GET', path: '/one' } },
        'a.b': { http: { method: 'GET', path: '/two' } },
      }),
    ).toThrow(/both render as the tool name/);
  });

  it('prefers a vertical’s own description over the API-document summary', () => {
    const tools = mcpToolsOf(operations);
    expect(tools.find((t) => t.operation === 'todo/described')?.description).toMatch(/knowledge base/);
    // Absent one, the sentence the operation already carries.
    expect(tools.find((t) => t.operation === 'todo/create-list')?.description).toBe('Start a list');
  });

  it('hints at what a tool does to the world, from the method alone', () => {
    const tools = mcpToolsOf(operations);
    expect(tools.find((t) => t.operation === 'todo/my-lists')?.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.operation === 'todo/delete-list')?.annotations.destructiveHint).toBe(true);
    expect(tools.find((t) => t.operation === 'todo/create-list')?.annotations.readOnlyHint).toBe(false);
  });

  it('adds what a write declares, and nothing that would make it look safer than its method', () => {
    const hints = (method: 'GET' | 'POST' | 'DELETE', mcp: object) =>
      mcpToolsOf({ 'todo/op': { http: { method, path: '/op' }, mcp } })[0]?.annotations;
    // A POST that archives is marked destructive, and saying it again changes nothing.
    expect(hints('POST', { destructive: true, idempotent: true })).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    // What `defineOperations` refuses changes nothing here either: a GET stays a read, a DELETE destructive.
    expect(hints('GET', { destructive: true, idempotent: false })).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    expect(hints('DELETE', { destructive: false })?.destructiveHint).toBe(true);
  });

  it('lets a POST that only reads say so (#4710), and never a DELETE or a destroyer', () => {
    const hints = (method: 'POST' | 'DELETE', mcp: object) =>
      mcpToolsOf({ 'todo/op': { http: { method, path: '/op' }, mcp } })[0]?.annotations;
    expect(hints('POST', { readOnly: true })).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    expect(hints('POST', { readOnly: false })?.readOnlyHint).toBe(false);
    expect(hints('POST', { readOnly: true, destructive: true })).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(hints('DELETE', { readOnly: true })).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  /**
   * The failure this prevents is silent: an agent pulls one page, sees no way to ask
   * for another, and reports the first 20 rows as the whole table.
   */
  it('spells the page trio into a paged read’s schema', () => {
    const tool = mcpToolsOf(operations).find((t) => t.operation === 'todo/list-items');
    const props = tool?.inputSchema['properties'] as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['listId', 'limit', 'cursor', 'order', 'sort']));
  });

  /** Stated, not merely enforced: the ceiling REFUSES, so an unstated bound is found by erroring. */
  it('states the page bounds an agent would otherwise discover by failing', () => {
    const tool = mcpToolsOf(operations).find((t) => t.operation === 'todo/list-items');
    const limit = (tool?.inputSchema['properties'] as Record<string, Record<string, unknown>>)['limit'];
    expect(limit).toMatchObject({ maximum: LIST_PAGE_MAX, default: LIST_PAGE_DEFAULT, minimum: 1 });
  });
});

describe('the handshake', () => {
  it('answers initialize with the revision it will actually speak', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'initialize', { protocolVersion: '2025-03-26' });
    expect(body.result.protocolVersion).toBe('2025-03-26');
    expect(body.result.capabilities.tools).toBeDefined();
    // None given, none said: the key is absent rather than empty.
    expect(body.result).not.toHaveProperty('instructions');
  });

  it('answers with the instructions it is given, resolved per request and only for a handshake', async () => {
    const instructions = vi.fn(async (c: { req: { header(name: string): string | undefined } }) => `Work with ${c.req.header('x-who')}.`);
    const app = new Hono();
    mountOperations(app, operations, async () => ({ invoke: async () => ({ ok: true }) }) as any, {
      mcp: { instructions, code: { instructions: 'Search before you call.' } },
    });
    const send = async (path: string, method: string) =>
      (await (
        await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-who': 'one customer at a time' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
        })
      ).json()) as any;
    expect((await send('/api/mcp', 'initialize')).result.instructions).toBe('Work with one customer at a time.');
    await send('/api/mcp', 'tools/list');
    expect(instructions).toHaveBeenCalledTimes(1);
    // The code-mode endpoint lists other tools, so it says its own.
    expect((await send('/api/mcp/code', 'initialize')).result.instructions).toBe('Search before you call.');
    expect(instructions).toHaveBeenCalledTimes(1);
  });

  it('falls back to its own latest rather than echoing a revision it does not speak', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'initialize', { protocolVersion: '1999-01-01' });
    expect(body.result.protocolVersion).toBe('2025-11-25');
  });

  it('names itself after the module its operations share', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'initialize', {});
    expect(body.result.serverInfo.name).toBe('todo');
  });

  it('answers a notification with 202 and no body', async () => {
    const { app } = harness();
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(res.status).toBe(202);
  });

  it('opens no event stream, and says so', async () => {
    const { app } = harness();
    const res = await app.request('/api/mcp');
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
  });
});

describe('calling a tool', () => {
  it('dispatches to the operation the tool was derived from', async () => {
    const { app, calls } = harness();
    const { body } = await rpc(app, 'tools/call', {
      name: 'todo_create-list',
      arguments: { title: 'Groceries' },
    });
    expect(calls).toEqual([{ name: 'todo/create-list', input: { title: 'Groceries' } }]);
    expect(body.result.isError).toBeUndefined();
    expect(JSON.parse(body.result.content[0].text)).toEqual({ ok: true });
  });

  it('carries the result once, as compact text', async () => {
    const { app } = harness({ invoke: () => ({ id: 'l1', nested: { a: 1 } }) });
    const { body } = await rpc(app, 'tools/call', { name: 'todo_create-list', arguments: { title: 'x' } });
    // Not twice (no `structuredContent` beside the text) and not indented: both were tokens
    // the model paid for and could not use.
    expect(body.result.structuredContent).toBeUndefined();
    expect(body.result.content).toHaveLength(1);
    expect(body.result.content[0].text).toBe('{"id":"l1","nested":{"a":1}}');
  });

  it('answers a non-object result as it is', async () => {
    const { app } = harness({ invoke: () => [1, 2] });
    const { body } = await rpc(app, 'tools/call', { name: 'todo_my-lists', arguments: {} });
    expect(JSON.parse(body.result.content[0].text)).toEqual([1, 2]);
  });

  // #2073: a page's rowCursors are an in-process answer; a handler that filtered its entries
  // after the read would otherwise hand the model the positions of the rows it dropped.
  it("never hands the model a page's rowCursors", async () => {
    const { app } = harness({ invoke: () => ({ entries: [{ id: 'a' }], nextCursor: null, rowCursors: ['a', 'hidden'] }) });
    const { body } = await rpc(app, 'tools/call', { name: 'todo_my-lists', arguments: {} });
    expect(JSON.parse(body.result.content[0].text)).toEqual({ entries: [{ id: 'a' }], nextCursor: null });
    expect(body.result.content[0].text).not.toContain('hidden');
  });

  it('invokes with no argument at all when the operation declares no input', async () => {
    const { app, calls } = harness();
    await rpc(app, 'tools/call', { name: 'todo_my-lists', arguments: {} });
    // `z.object({})` cannot say "no body": a handler typed for `undefined` rejects `{}`.
    expect(calls[0]?.input).toBeUndefined();
  });

  /**
   * The HTTP mount discards a query string for a no-input operation, so this has to
   * discard hallucinated arguments — otherwise one operation sees a different input
   * depending on which transport reached it.
   */
  it('discards arguments a model invented for a no-input tool', async () => {
    const { app, calls } = harness();
    await rpc(app, 'tools/call', { name: 'todo_my-lists', arguments: { mine: true } });
    expect(calls[0]?.input).toBeUndefined();
  });

  it('will not let a caller talk the model out of a pinned field', async () => {
    const { app, calls } = harness();
    await rpc(app, 'tools/call', {
      name: 'todo_pinned',
      arguments: { entityType: 'invoice', entityId: 'e1', note: 'hi' },
    });
    expect((calls[0]?.input as Record<string, unknown>)['entityType']).toBe('workorder');
  });

  it('applies the platform’s page default, as the HTTP mount does', async () => {
    const { app, calls } = harness();
    await rpc(app, 'tools/call', { name: 'todo_list-items', arguments: { listId: 'l1' } });
    expect((calls[0]?.input as Record<string, unknown>)['limit']).toBe(LIST_PAGE_DEFAULT);
  });

  /**
   * REFUSED, not silently capped — the same answer `?limit=100000` gets over HTTP,
   * because it is the same `listPageQuery` deciding. An agent that asked for 100 000
   * rows and quietly received 200 could not tell a capped page from the end of the
   * walk, and would report the first page as the whole table.
   */
  it('refuses a limit above the ceiling, as the HTTP mount does', async () => {
    const { app, calls } = harness();
    const { body } = await rpc(app, 'tools/call', {
      name: 'todo_list-items',
      arguments: { listId: 'l1', limit: LIST_PAGE_MAX + 1 },
    });
    expect(body.result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('refuses a tool it does not have', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'tools/call', { name: 'todo_nonesuch', arguments: {} });
    expect(body.error.code).toBe(-32602);
  });

  it('will not dispatch to an operation excluded from the surface', async () => {
    const { app, calls } = harness();
    const { body } = await rpc(app, 'tools/call', { name: 'todo_record-answer', arguments: { turnId: 't' } });
    expect(body.error.code).toBe(-32602);
    expect(calls).toEqual([]);
  });
});

/**
 * The split this surface exists to get right. Authentication is the transport's
 * business — a 401 is what makes a client start its authorization flow. Authorization
 * is the agent's — a refusal it can read is a refusal it can work around, where a
 * transport error looks like the session itself is broken.
 */
describe('authentication is transport-level, authorization is in-band', () => {
  it('lets an anonymous call fail as a 401, not as a tool error', async () => {
    const app = new Hono();
    mountOperations(app, operations, async () => {
      throw new HTTPException(401, { message: 'anonymous' });
    });
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'todo_my-lists' } }),
    });
    expect(res.status).toBe(401);
  });

  it('hands a refused permission back as a tool error the agent can read', async () => {
    const { app } = harness({
      invoke: () => {
        throw new PermissionDenied('list:read');
      },
    });
    const { status, body } = await rpc(app, 'tools/call', { name: 'todo_my-lists', arguments: {} });
    expect(status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.error).toBeUndefined();
  });

  it('hands a failed input parse back the same way', async () => {
    const { app } = harness({
      invoke: () => {
        throw new z.ZodError([]);
      },
    });
    const { body } = await rpc(app, 'tools/call', { name: 'todo_create-list', arguments: {} });
    expect(body.result.isError).toBe(true);
  });

  it('requires a principal before it will list tools', async () => {
    let resolved = 0;
    const { app } = harness({ resolve: () => void resolved++ });
    await rpc(app, 'tools/list', {});
    expect(resolved).toBe(1);
  });

  /**
   * The whole endpoint, not two of its verbs. Authenticating only the scope-touching
   * methods would let a client shake hands anonymously and meet the 401 on its SECOND
   * request — a false start before discovery, where the first message should carry it.
   */
  it('authenticates the handshake too, so the first message is the one that 401s', async () => {
    const app = new Hono();
    mountOperations(app, operations, async () => {
      throw new HTTPException(401, { message: 'anonymous' });
    });
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(res.status).toBe(401);
  });
});

describe('tools/list shows what the caller could do (#3360)', () => {
  const keyed = {
    'desk/read': { summary: 'Read', permission: 'desk:read', http: { method: 'GET', path: '/read' } },
    'desk/admin': { summary: 'Administer', permission: 'desk:admin', http: { method: 'POST', path: '/admin' } },
    'desk/open': { summary: 'Declares no key', http: { method: 'GET', path: '/open' } },
  } as const;
  /** A mount whose stub answers `held` as `heldPermissions` (absent when undefined), optionally delegated. */
  function shown(held: (() => Promise<string[]>) | undefined, delegation?: McpDelegation) {
    const app = new Hono();
    const invoked: string[] = [];
    mountOperations(app, keyed, async (c) => {
      if (delegation) setMcpDelegation(c, delegation);
      return {
        invoke: async (name: string) => {
          invoked.push(name);
          return { ok: true };
        },
        ...(held ? { heldPermissions: held } : {}),
      } as never;
    });
    const names = async () => ((await rpc(app, 'tools/list', {})).body.result.tools as { name: string }[]).map((t) => t.name).sort();
    return { app, invoked, names };
  }

  it.each([
    ['holds one key: its tool and the keyless one', async () => ['desk:read'], undefined, ['desk_open', 'desk_read']],
    ['a stub that cannot say: everything', undefined, undefined, ['desk_admin', 'desk_open', 'desk_read']],
    ['a read that fails: everything', async () => { throw new Error('down'); }, undefined, ['desk_admin', 'desk_open', 'desk_read']],
    ['delegated: only what the scope reaches, never a keyless tool', async () => ['desk:read', 'desk:admin'], { actor: 'helpdesk', scope: ['desk:admin'] }, ['desk_admin']],
  ] as const)('%s', async (_case, held, delegation, expected) => {
    // The failing read logs one line; kept out of the test output.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await shown(held as never, delegation as McpDelegation | undefined).names()).toEqual(expected);
    } finally {
      logged.mockRestore();
    }
  });

  it('is presentation only: a hidden tool is still dispatched to its own check', async () => {
    const { app, invoked, names } = shown(async () => []);
    expect(await names()).toEqual(['desk_open']);
    await rpc(app, 'tools/call', { name: 'desk_admin', arguments: {} });
    expect(invoked).toEqual(['desk/admin']);
  });
});

describe('the endpoint itself', () => {
  it('is mounted without being asked for', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'tools/list', {});
    expect(body.result.tools.length).toBeGreaterThan(0);
  });

  it('can be turned off', async () => {
    const app = new Hono();
    mountOperations(app, operations, async () => ({}) as never, { mcp: false });
    const res = await app.request('/api/mcp', { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });

  it('rejects a body that is not JSON with a parse error', async () => {
    const { app } = harness();
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe(-32700);
  });

  it('refuses a pinned protocol revision it does not speak', async () => {
    const { app, calls } = harness();
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'MCP-Protocol-Version': '1999-01-01' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'todo_my-lists' } }),
    });
    expect(res.status).toBe(400);
    // Refused BEFORE dispatch — answering under a contract we never agreed to is worse
    // than refusing, because we would be guessing at its framing.
    expect(calls).toEqual([]);
  });

  /**
   * #1711: on `initialize` the header is a PROPOSAL — nothing has been negotiated yet.
   * Refusing it 400'd every client newer than our list before the resolver, so an
   * anonymous one never saw the 401 challenge and could not discover how to sign in.
   */
  describe('an unknown pin on the handshake is a proposal, not a refusal (#1711)', () => {
    const UNKNOWN = '2099-01-01';
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: UNKNOWN } };
    const send = (app: Hono, body: unknown, pin?: string) =>
      app.request('https://desk.example/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(pin ? { 'MCP-Protocol-Version': pin } : {}) },
        body: JSON.stringify(body),
      });
    const anonymous = () => {
      let resolved = 0;
      const app = new Hono();
      mountOperations(
        app,
        operations,
        async () => {
          resolved++;
          throw new HTTPException(401, { message: 'anonymous' });
        },
        { mcp: { protectedResource: { authorizationServers: ['https://issuer.example'] } } },
      );
      return { app, resolved: () => resolved };
    };

    it('negotiates down to its own latest for an authenticated client', async () => {
      const { app } = harness();
      const res = await send(app, initialize, UNKNOWN);
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).result.protocolVersion).toBe('2025-11-25');
    });

    it('answers an anonymous client with the 401 challenge, not a 400', async () => {
      const { app, resolved } = anonymous();
      const res = await send(app, initialize, UNKNOWN);
      expect(res.status).toBe(401);
      expect(res.headers.get('WWW-Authenticate')).toBe(
        'Bearer resource_metadata="https://desk.example/.well-known/oauth-protected-resource/api/mcp"',
      );
      expect(resolved()).toBe(1);
    });

    it('behaves exactly as an initialize that pins nothing', async () => {
      const unpinned = await send(anonymous().app, initialize);
      const pinned = await send(anonymous().app, initialize, UNKNOWN);
      expect(pinned.status).toBe(unpinned.status);
      expect([...pinned.headers]).toEqual([...unpinned.headers]);
      expect(await pinned.text()).toBe(await unpinned.text());

      const okUnpinned = await send(harness().app, initialize);
      const okPinned = await send(harness().app, initialize, UNKNOWN);
      expect(okPinned.status).toBe(okUnpinned.status);
      expect(await okPinned.json()).toEqual(await okUnpinned.json());
    });

    it('still refuses a batch that carries a real call beside initialize, before the call runs', async () => {
      let resolved = 0;
      const { app, calls } = harness({ resolve: () => void resolved++ });
      const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'todo_my-lists' } };
      const res = await send(app, [initialize, call], UNKNOWN);
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).error.code).toBe(-32022);
      // Who is calling comes first (#4841); an anonymous batch gets the 401 instead.
      expect(resolved).toBe(1);
      expect(calls).toEqual([]);
    });

    it('still refuses notifications/initialized under a pin it never answered with', async () => {
      const { app } = harness();
      const res = await send(app, { jsonrpc: '2.0', method: 'notifications/initialized' }, UNKNOWN);
      expect(res.status).toBe(400);
    });
  });

  it('accepts a request that pins no revision at all', async () => {
    const { app } = harness();
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(res.status).toBe(200);
  });

  it('refuses a method it does not implement', async () => {
    const { app } = harness();
    const { body } = await rpc(app, 'resources/list', {});
    expect(body.error.code).toBe(-32601);
  });
});

/**
 * The other half of MCP authorization: a client that gets a 401 has to be able to find
 * out WHERE to authenticate. Without this the 401 is a dead end and a token has to be
 * configured by hand.
 */
describe('protected-resource metadata (RFC 9728)', () => {
  /** A mount whose `resolveStub` always refuses, so every call is the 401 path. */
  function unauthenticated(mcp?: Record<string, unknown>) {
    const app = new Hono();
    mountOperations(
      app,
      operations,
      async () => {
        throw new HTTPException(401, { message: 'anonymous' });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { ...(mcp ? { mcp: mcp as any } : {}) },
    );
    return app;
  }

  const post = (app: Hono) =>
    app.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

  it('serves the document at the path-inserted well-known URL', async () => {
    const app = unauthenticated({ protectedResource: { authorizationServers: ['https://issuer.example'] } });
    const res = await app.request('/.well-known/oauth-protected-resource/api/mcp');
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc['authorization_servers']).toEqual(['https://issuer.example']);
    expect(doc['bearer_methods_supported']).toEqual(['header']);
    expect(String(doc['resource'])).toMatch(/\/api\/mcp$/);
  });

  it('serves the root form too, for a client that predates path insertion', async () => {
    const app = unauthenticated({ protectedResource: { authorizationServers: ['https://issuer.example'] } });
    expect((await app.request('/.well-known/oauth-protected-resource')).status).toBe(200);
  });

  it('resolves the issuer per request, because a hosted install has its own', async () => {
    const seen: string[] = [];
    const app = unauthenticated({
      protectedResource: {
        authorizationServers: (c: { req: { url: string } }) => {
          seen.push(new URL(c.req.url).host);
          return [`https://issuer.example/${new URL(c.req.url).host}`];
        },
      },
    });
    const res = await app.request('https://desk-a.example/.well-known/oauth-protected-resource/api/mcp');
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc['authorization_servers']).toEqual(['https://issuer.example/desk-a.example']);
    expect(seen).toEqual(['desk-a.example']);
  });

  /**
   * An empty list is a fact about an unconfigured install, not an error. Publishing
   * `authorization_servers: []` would claim the resource has no issuer, which sends a
   * client somewhere different from "nobody has configured this yet".
   */
  it('omits the field rather than publishing an empty issuer list', async () => {
    const app = unauthenticated({ protectedResource: { authorizationServers: [] } });
    const doc = (await (await app.request('/.well-known/oauth-protected-resource/api/mcp')).json()) as Record<string, unknown>;
    expect(doc['authorization_servers']).toBeUndefined();
    expect(doc['resource']).toBeDefined();
  });

  it('points a 401 at the document it actually serves', async () => {
    const app = unauthenticated({ protectedResource: { authorizationServers: ['https://issuer.example'] } });
    const res = await post(app);
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe(
      'Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource/api/mcp"',
    );
  });

  it('publishes discovery by default even without an explicit issuer', async () => {
    const res = await post(unauthenticated());
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe(
      'Bearer resource_metadata="http://localhost/.well-known/oauth-protected-resource/api/mcp"',
    );
  });

  it('keeps the vertical’s own error envelope on the challenged 401', async () => {
    const res = await post(unauthenticated({ protectedResource: { authorizationServers: ['https://i.example'] } }));
    expect(res.headers.get('content-type')).toMatch(/problem\+json/);
  });

  it('serves metadata without claiming an issuer when auth discovery is unavailable', async () => {
    const response = await unauthenticated().request('/.well-known/oauth-protected-resource/api/mcp');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ resource: 'http://localhost/api/mcp', bearer_methods_supported: ['header'] });
  });
});

/**
 * The production bug (#1182 shipped, then found by probing prod): a 401 that carried no
 * `WWW-Authenticate` and an empty `detail`, while every test here passed.
 *
 * A pushed vertical is a BUNDLE and can hold two copies of `hono/http-exception`. Any
 * branch keyed on `err instanceof HTTPException` then takes the wrong door for a genuine
 * exception. These cases raise a FOREIGN exception — the same shape, a different class —
 * which is what the second copy produces, and is the condition a single-Hono test can
 * never reach on its own.
 */
describe('a 401 raised by a foreign HTTPException still challenges', () => {
  /** Structurally an HTTPException; deliberately not the one this package imported. */
  class ForeignHttpException extends Error {
    constructor(
      readonly status: number,
      readonly res?: Response,
    ) {
      super('unauthorized');
    }
  }

  const app = (prepared?: Response) => {
    const a = new Hono();
    mountOperations(a, operations, async () => {
      throw new ForeignHttpException(401, prepared);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }, { mcp: { protectedResource: { authorizationServers: ['https://issuer.example'] } } } as any);
    return a;
  };

  const post = (a: Hono) =>
    a.request('/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });

  it('answers 401 rather than treating it as a tool error', async () => {
    expect((await post(app())).status).toBe(401);
  });

  it('carries the challenge — the half that was missing in production', async () => {
    const res = await post(app());
    expect(res.headers.get('WWW-Authenticate')).toMatch(/^Bearer resource_metadata="/);
  });

  it('keeps the vertical’s problem envelope, with a real detail', async () => {
    const res = await post(app());
    expect(res.headers.get('content-type')).toMatch(/problem\+json/);
    // The empty `detail` was the tell in production: the document had been rebuilt from
    // a message-less exception instead of taken from the response the route prepared.
    expect(((await res.json()) as { detail?: string }).detail).toBeTruthy();
  });

  // The inverse of the bug above, and just as easy to ship: rebuilding the document
  // unconditionally would throw away a response the route had already prepared. A
  // vertical that answers 401 with its own challenge — its own realm, its own
  // parameters — means the one it wrote, and this mount is not entitled to overwrite it.
  it('hands back a prepared response untouched, challenge and all', async () => {
    const res = await post(
      app(
        new Response(JSON.stringify({ title: 'Unauthorized', detail: 'token expired' }), {
          status: 401,
          headers: {
            'content-type': 'application/problem+json',
            'WWW-Authenticate': 'Bearer realm="theirs", error="invalid_token"',
          },
        }),
      ),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer realm="theirs", error="invalid_token"');
    expect(((await res.json()) as { detail?: string }).detail).toBe('token expired');
  });

  it('adds the challenge to a prepared response that named none, keeping its body', async () => {
    const res = await post(
      app(
        new Response(JSON.stringify({ title: 'Unauthorized', detail: 'sign in first' }), {
          status: 401,
          headers: { 'content-type': 'application/problem+json' },
        }),
      ),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toMatch(/^Bearer resource_metadata="/);
    expect(((await res.json()) as { detail?: string }).detail).toBe('sign in first');
  });
});

/**
 * The audience half of MCP authorization (#1619): a token counts here only if it was
 * minted for THIS endpoint.
 *
 * Every vertical on one team auth-server trusts the same issuer, so a resolver that checks
 * the signature and the issuer alone accepts a token another vertical's endpoint asked
 * for — the confused deputy RFC 8707's `aud` exists to stop. The mount holds the token to
 * the SAME resource string its document publishes, before the resolver runs.
 *
 * The tokens below are unsigned on purpose. Signature verification is the resolver's job
 * and this mount has no keys, so the property to prove is that the check can only REFUSE:
 * a right-`aud` token still has to get past the resolver, which is modelled here by a
 * resolver that counts its calls and can say no.
 */
describe('a token minted for another audience is refused before the resolver', () => {
  const b64url = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  /** A JWS-shaped token with these claims. The signature is junk, and nothing here reads it. */
  const jwt = (claims: Record<string, unknown>) =>
    `${b64url({ alg: 'EdDSA', typ: 'JWT' })}.${b64url({ iss: 'https://issuer.example', sub: 'u1', ...claims })}.c2ln`;

  const A = 'https://desk-a.example';
  const B = 'https://desk-b.example';

  function app(opts: { admit?: boolean; protectedResource?: Record<string, unknown> } = {}) {
    let resolved = 0;
    const a = new Hono();
    mountOperations(
      a,
      operations,
      async () => {
        resolved++;
        if (opts.admit === false) throw new HTTPException(401, { message: 'bad signature' });
        return { invoke: async () => ({ ok: true }) } as never;
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { mcp: { protectedResource: opts.protectedResource ?? { authorizationServers: ['https://issuer.example'] } } } as any,
    );
    return { app: a, resolved: () => resolved };
  }

  const call = (a: Hono, origin: string, authorization?: string) =>
    a.request(`${origin}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });

  it("refuses vertical B's token at vertical A's endpoint, and never asks A's resolver", async () => {
    const { app: a, resolved } = app();
    const res = await call(a, A, `Bearer ${jwt({ aud: `${B}/api/mcp` })}`);
    expect(res.status).toBe(401);
    expect(resolved()).toBe(0);
    // `invalid_token`, with the document that says which resource to ask for instead.
    expect(res.headers.get('WWW-Authenticate')).toBe(
      `Bearer resource_metadata="${A}/.well-known/oauth-protected-resource/api/mcp", error="invalid_token", ` +
        `error_description="this token was not issued for ${A}/api/mcp"`,
    );
    expect(res.headers.get('content-type')).toMatch(/problem\+json/);
  });

  it('refuses an id_token presented as a bearer — its audience is a client, not this resource', async () => {
    const { app: a, resolved } = app();
    const res = await call(a, A, `Bearer ${jwt({ aud: 'some-client-id', azp: 'some-client-id' })}`);
    expect(res.status).toBe(401);
    expect(resolved()).toBe(0);
  });

  it('refuses a token that names no audience at all', async () => {
    const { app: a } = app();
    expect((await call(a, A, `Bearer ${jwt({})}`)).status).toBe(401);
  });

  it('accepts a token whose audience is this endpoint', async () => {
    const { app: a, resolved } = app();
    const res = await call(a, A, `Bearer ${jwt({ aud: `${A}/api/mcp` })}`);
    expect(res.status).toBe(200);
    expect(resolved()).toBe(1);
  });

  it('accepts it among others — the auth-server adds userinfo to `aud` when openid was asked for', async () => {
    const { app: a } = app();
    const res = await call(a, A, `Bearer ${jwt({ aud: [`${A}/api/mcp`, 'https://issuer.example/api/auth/oauth2/userinfo'] })}`);
    expect(res.status).toBe(200);
  });

  it('holds the token to the origin it arrived on — the same vertical on another hostname is another resource', async () => {
    const { app: a } = app();
    expect((await call(a, 'https://crm.acme.example', `Bearer ${jwt({ aud: `${A}/api/mcp` })}`)).status).toBe(401);
  });

  it('holds the token to a pinned `resource`, the same string the document publishes', async () => {
    const pinned = 'https://api.desk-a.example/mcp';
    const { app: a } = app({ protectedResource: { authorizationServers: ['https://issuer.example'], resource: pinned } });
    expect((await call(a, A, `Bearer ${jwt({ aud: pinned })}`)).status).toBe(200);
    expect((await call(a, A, `Bearer ${jwt({ aud: `${A}/api/mcp` })}`)).status).toBe(401);
    const doc = (await (await a.request(`${A}/.well-known/oauth-protected-resource/api/mcp`)).json()) as { resource: string };
    expect(doc.resource).toBe(pinned);
  });

  /** The property that makes reading an unverified claim safe: passing here admits nobody. */
  it('grants nothing on its own — a right-audience token the resolver rejects is still a 401', async () => {
    const { app: a, resolved } = app({ admit: false });
    const res = await call(a, A, `Bearer ${jwt({ aud: `${A}/api/mcp` })}`);
    expect(res.status).toBe(401);
    expect(resolved()).toBe(1);
  });

  it('leaves a request with no bearer to the resolver — a cookie session is its business', async () => {
    const { app: a, resolved } = app();
    expect((await call(a, A)).status).toBe(200);
    expect(resolved()).toBe(1);
  });

  it('leaves an opaque bearer to the resolver — it carries no audience this mount could read', async () => {
    const { app: a, resolved } = app({ admit: false });
    expect((await call(a, A, 'Bearer opaque-access-token')).status).toBe(401);
    expect(resolved()).toBe(1);
  });

  it('enforces audience with default metadata', async () => {
    const a = new Hono();
    mountOperations(a, operations, async () => ({ invoke: async () => ({ ok: true }) }) as never);
    const res = await call(a, A, `Bearer ${jwt({ aud: `${B}/api/mcp` })}`);
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe(
      `Bearer resource_metadata="${A}/.well-known/oauth-protected-resource/api/mcp", error="invalid_token", error_description="this token was not issued for ${A}/api/mcp"`,
    );
  });
});

/**
 * #1746, and #1237 on the MCP path: a tool call fills in the same record the HTTP mount
 * does and stamps the same invocation id, so an assistant's calls are as visible in the
 * log as a person's. The tool error is answered in-band as a 200, so the code is what
 * tells the line it failed.
 */
describe('the per-request record on a tool call (#1746)', () => {
  function recordHarness(invoke: (options?: { invocationId?: string; onEmitted?: (r: unknown) => void; onLogLines?: (n: number) => void }) => unknown) {
    const record: InvocationRecord = {};
    const seen: (string | undefined)[] = [];
    const app = new Hono();
    app.use('*', async (c, next) => {
      const set = (c as unknown as { set: (k: string, v: unknown) => void }).set;
      set('substratInvocationId', 'inv-1');
      set(INVOCATION_RECORD_KEY, record);
      await next();
    });
    mountOperations(app, operations, async () => ({
      subjectKind: 'principal',
      invoke: async (_n: string, _i: unknown, options?: { invocationId?: string; onEmitted?: (r: unknown) => void; onLogLines?: (n: number) => void }) => {
        seen.push(options?.invocationId);
        return invoke(options);
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any);
    return { app, record, seen };
  }

  it('records the tool\'s operation and what it emitted, and stamps the invocation id', async () => {
    const report = { events: [{ type: 'todo.list-created', entity: 'list:1' }], total: 1 };
    const { app, record, seen } = recordHarness((options) => {
      options?.onEmitted?.(report);
      return { ok: true };
    });
    await rpc(app, 'tools/call', { name: 'todo_create-list', arguments: { title: 'x' } });
    expect(seen).toEqual(['inv-1']);
    expect(record).toEqual({ operation: 'todo/create-list', principalKind: 'principal', mcp: MCP_LINE, emitted: report });
  });

  it('records the code of a tool error answered in-band', async () => {
    const { app, record } = recordHarness(() => {
      throw new PermissionDenied(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        'todo:create' as any,
      );
    });
    await rpc(app, 'tools/call', { name: 'todo_create-list', arguments: { title: 'x' } });
    expect(record).toMatchObject({ operation: 'todo/create-list', problemCode: 'permission_denied' });
  });

  it("names only the last tool of a batch, with none of an earlier tool's outcome", async () => {
    const report = { events: [{ type: 'todo.list-created', entity: 'list:1' }], total: 1 };
    let first = true;
    // The first call fails in-band, the second succeeds having emitted nothing: neither the
    // first's code nor any stale report may reach the line beside the second's name.
    const failing = recordHarness(() => {
      if (first) {
        first = false;
        throw new PermissionDenied(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          'todo:create' as any,
        );
      }
      return { ok: true };
    });
    const batch = (target: Hono) =>
      target.request('/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([
          { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'todo_create-list', arguments: { title: 'a' } } },
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'todo_my-lists', arguments: {} } },
        ]),
      });
    await batch(failing.app);
    expect(failing.record).toEqual({ operation: 'todo/my-lists', principalKind: 'principal', mcp: MCP_LINE });

    // And the other way round: an earlier tool's events do not survive into a later one
    // that reported none.
    let emitting = true;
    const second = recordHarness((options) => {
      if (emitting) {
        emitting = false;
        options?.onEmitted?.(report);
      }
      return { ok: true };
    });
    await batch(second.app);
    expect(second.record).toEqual({ operation: 'todo/my-lists', principalKind: 'principal', mcp: MCP_LINE });

    // #2762: the line count is the batch's — every tool writes under the request's one id.
    const counts = [2, 3];
    const counting = recordHarness((options) => {
      options?.onLogLines?.(counts.shift()!);
      return { ok: true };
    });
    await batch(counting.app);
    expect(counting.record.logLines).toBe(5);
  });
});

/**
 * #1331 on the MCP door: a tool call is walked for field coverage exactly as a mounted route
 * is, with the same rules. Armed only by the router (#1923), names only, nothing recorded
 * for a call that failed, and unarmed the result is never so much as looked at.
 */
describe('the field walk on a tool call (#1331)', () => {
  /** A value no record may ever contain. */
  const SECRET = 'value-7e2a-never-recorded@example.com';
  const card = z.object({ id: z.string(), title: z.string(), note: z.string().optional(), owner_email: z.string() });
  const ops = {
    'acme/get-card': { summary: 'One card', output: card, http: { method: 'GET', path: '/card' } },
    'acme/list-cards': { summary: 'Cards', output: card, paged: {}, http: { method: 'GET', path: '/cards' } },
    'acme/ping': { summary: 'No declared output', http: { method: 'GET', path: '/ping' } },
  } as const;

  function walked(invoke: (operation: string) => unknown, seed?: (record: InvocationRecord) => void) {
    const record: InvocationRecord = {};
    seed?.(record);
    const app = new Hono<{ Bindings: typeof ENV }>();
    stampInto(app, record);
    mountOperations(app, ops, async () => ({
      subjectKind: 'principal',
      invoke: async (operation: string) => invoke(operation),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any);
    const call = (tools: string[], headers: Record<string, string> = {}) =>
      quietly(async () =>
        app.request(
          '/api/mcp',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(
              tools.map((name, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name, arguments: {} } })),
            ),
          },
          ENV,
        ),
      );
    return { record, call };
  }

  const cardResult = () => ({ id: 'c1', title: SECRET, owner_email: SECRET, extra: SECRET, [SECRET]: 1 });

  it('armed, a tool call records which declared fields the result carried, and no value', async () => {
    const { record, call } = walked(cardResult);
    expect((await call(['acme_get-card'], ARMED)).status).toBe(200);
    expect(record.outputFields).toEqual({ present: ['id', 'title', 'owner_email'], empty: [], absent: ['note'] });
    expect(JSON.stringify(record)).not.toContain(SECRET);
  });

  it('armed, a paged tool is walked on its first entry', async () => {
    const { record, call } = walked(() => ({ entries: [cardResult()], nextCursor: null }));
    await call(['acme_list-cards'], ARMED);
    expect(record.outputFields).toEqual({ present: ['id', 'title', 'owner_email'], empty: [], absent: ['note'] });
  });

  /** Every way a result is looked at while one tool call is answered. */
  function touchesOf(tool: string, headers: Record<string, string> | undefined) {
    const touched: string[] = [];
    const proxy = new Proxy(cardResult(), {
      get(t, k, r) {
        if (k !== 'then') touched.push(`get:${String(k)}`);
        return Reflect.get(t, k, r);
      },
      getOwnPropertyDescriptor(t, k) {
        touched.push(`desc:${String(k)}`);
        return Reflect.getOwnPropertyDescriptor(t, k);
      },
      has(t, k) {
        touched.push(`in:${String(k)}`);
        return Reflect.has(t, k);
      },
      ownKeys(t) {
        touched.push('ownKeys');
        return Reflect.ownKeys(t);
      },
    });
    const { record, call } = walked(() => proxy);
    return { touched, record, done: call([tool], headers) };
  }

  it('unarmed, the walk never touches the result and the record is exactly as before', async () => {
    // The serialiser reads a result to answer the call, so "untouched" is stated against a
    // control: a tool declaring no output is never walked, and the walked tool, unarmed,
    // must be looked at exactly as often and in exactly the same way.
    const control = touchesOf('acme_ping', ARMED);
    expect((await control.done).status).toBe(200);
    expect(control.touched.length).toBeGreaterThan(0);
    const { 'x-substrat-router': _signature, ...unsigned } = ARMED;
    for (const headers of [
      undefined,
      routed,
      { ...routed, [FIELD_COVERAGE_HEADER]: 'true' },
      { ...routed, [FIELD_COVERAGE_HEADER]: 'ON' },
      // #1923: unsigned or wrongly signed, the header is a caller's claim.
      unsigned,
      { ...ARMED, 'x-substrat-router': 'i-guessed' },
    ]) {
      const run = touchesOf('acme_get-card', headers);
      expect((await run.done).status).toBe(200);
      expect(run.touched).toEqual(control.touched);
      expect(run.record).toEqual({ operation: 'acme/get-card', principalKind: 'principal', mcp: MCP_LINE });
    }
    // The positive twin: armed, the same tool is looked at more, so the comparison can fail.
    const armed = touchesOf('acme_get-card', ARMED);
    await armed.done;
    expect(armed.touched.length).toBeGreaterThan(control.touched.length);
    expect(armed.record.outputFields).toBeDefined();
  });

  it('a failing tool carries no fields, in-band or by a serialisation that throws after the walk', async () => {
    const denied = walked(() => {
      throw new PermissionDenied(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        'acme:read' as any,
      );
    });
    await denied.call(['acme_get-card'], ARMED);
    expect(denied.record).toMatchObject({ operation: 'acme/get-card', problemCode: 'permission_denied' });
    expect(denied.record).not.toHaveProperty('outputFields');

    // The walk reads `id`, `title` and `owner_email` fine; `JSON.stringify` then throws on the
    // BigInt, so no response ever carried those fields.
    const unserialisable = walked(() => ({ id: 'c1', title: 'T', owner_email: 'x', big: 1n }));
    await Promise.resolve(unserialisable.call(['acme_get-card'], ARMED)).catch(() => undefined);
    expect(unserialisable.record).not.toHaveProperty('outputFields');
  });

  it("two calls on one line never share fields: the second tool's line is its own", async () => {
    // A walked tool followed by one that declares no output.
    const noOutput = walked((operation) => (operation === 'acme/get-card' ? cardResult() : { ok: true }));
    await noOutput.call(['acme_get-card', 'acme_ping'], ARMED);
    expect(noOutput.record).toEqual({ operation: 'acme/ping', principalKind: 'principal', mcp: MCP_LINE });

    // A walked tool followed by one that fails.
    const failing = walked((operation) => {
      if (operation === 'acme/get-card') return cardResult();
      throw new PermissionDenied(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        'acme:read' as any,
      );
    });
    await failing.call(['acme_get-card', 'acme_list-cards'], ARMED);
    expect(failing.record).toMatchObject({ operation: 'acme/list-cards', problemCode: 'permission_denied' });
    expect(failing.record).not.toHaveProperty('outputFields');

    // And two walked tools: the line carries the second's report, not a merge.
    const both = walked((operation) =>
      operation === 'acme/get-card' ? cardResult() : { entries: [{ id: 'c2', title: 'T', note: null, owner_email: 'x' }], nextCursor: null },
    );
    await both.call(['acme_get-card', 'acme_list-cards'], ARMED);
    expect(both.record.outputFields).toEqual({ present: ['id', 'title', 'owner_email'], empty: ['note'], absent: [] });
  });

  it("an HTTP call's fields already on the record never ride a tool call — armed or not", async () => {
    const stale = { present: ['id'], empty: [], absent: ['title'] };
    for (const headers of [undefined, ARMED]) {
      const { record, call } = walked(
        () => ({ ok: true }),
        (r) => {
          r.outputFields = stale;
        },
      );
      await call(['acme_ping'], headers);
      expect(record).not.toHaveProperty('outputFields');
    }
  });

  it('a page held behind a getter is left unobserved, and the walk never runs the getter', async () => {
    const reads = async (headers: Record<string, string> | undefined) => {
      let ran = 0;
      const { record, call } = walked(() => ({
        get entries() {
          ran++;
          return [cardResult()];
        },
        nextCursor: null,
      }));
      await call(['acme_list-cards'], headers);
      return { ran, record };
    };
    // The serialiser reads the getter to answer the call; unarmed is that baseline, and
    // armed must read it no more often.
    const unarmed = await reads(undefined);
    const armed = await reads(ARMED);
    expect(unarmed.ran).toBeGreaterThan(0);
    expect(armed.ran).toBe(unarmed.ran);
    expect(armed.record).not.toHaveProperty('outputFields');
  });
});

describe('narrowing a read with `fields`', () => {
  const Row = z.object({ id: z.string(), title: z.string(), body: z.string(), done: z.boolean() });
  const ops = {
    'note/list': {
      summary: 'Notes',
      output: Row,
      paged: { sortKey: 'id' },
      http: { method: 'GET', path: '/notes' },
    },
    'note/get': {
      summary: 'One note',
      input: z.object({ noteId: z.string() }),
      output: Row,
      http: { method: 'GET', path: '/notes/{noteId}' },
    },
    'note/create': { summary: 'New', input: z.object({ title: z.string() }), output: Row, http: { method: 'POST', path: '/notes' } },
    'note/own-fields': {
      summary: 'Declares its own `fields`',
      input: z.object({ fields: z.string() }),
      output: Row,
      http: { method: 'GET', path: '/own' },
    },
  } as const;
  const row = { id: 'n1', title: 'T', body: 'x'.repeat(50), done: false };

  function mount(result: unknown) {
    const calls: { name: string; input: unknown }[] = [];
    const app = new Hono();
    mountOperations(app, ops, async () => {
      return {
        invoke: async (name: string, input: unknown) => {
          calls.push({ name, input });
          return result;
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any;
    });
    return { app, calls };
  }
  const tool = (name: string) => mcpToolsOf(ops).find((t) => t.operation === name)!;

  it('offers the declared columns as an enum on a read, and on nothing else', () => {
    const props = (n: string) => (tool(n).inputSchema as { properties: Record<string, any> }).properties;
    expect(props('note/list')['fields'].items.enum).toEqual(['id', 'title', 'body', 'done']);
    expect(props('note/get')['fields'].items.enum).toEqual(['id', 'title', 'body', 'done']);
    expect(props('note/create')).not.toHaveProperty('fields');
    // The vertical's own `fields` input keeps its meaning.
    expect(props('note/own-fields')['fields']).toEqual({ type: 'string' });
  });

  it('offers none for a read whose output names no columns', () => {
    const props = (mcpToolsOf(operations).find((t) => t.operation === 'todo/my-lists')!.inputSchema as any).properties;
    expect(props).not.toHaveProperty('fields');
  });

  it('keeps only the asked columns of each entry, and the page envelope', async () => {
    const { app, calls } = mount({ entries: [row, { ...row, id: 'n2' }], nextCursor: 'c1' });
    const { body } = await rpc(app, 'tools/call', { name: 'note_list', arguments: { fields: ['title', 'id'] } });
    expect(JSON.parse(body.result.content[0].text)).toEqual({
      entries: [
        { title: 'T', id: 'n1' },
        { title: 'T', id: 'n2' },
      ],
      nextCursor: 'c1',
    });
    // The operation never sees the MCP-only argument.
    expect(calls[0]!.input).not.toHaveProperty('fields');
  });

  it('narrows a single entry', async () => {
    const { app } = mount(row);
    const { body } = await rpc(app, 'tools/call', { name: 'note_get', arguments: { noteId: 'n1', fields: ['done'] } });
    expect(JSON.parse(body.result.content[0].text)).toEqual({ done: false });
  });

  it('returns every column when `fields` is omitted', async () => {
    const { app } = mount(row);
    const { body } = await rpc(app, 'tools/call', { name: 'note_get', arguments: { noteId: 'n1' } });
    expect(JSON.parse(body.result.content[0].text)).toEqual(row);
  });

  it.each([[['nope']], [[]], ['title'], [['title', 7]]])('refuses %j in-band, and runs nothing', async (fields) => {
    const { app, calls } = mount(row);
    const { status, body } = await rpc(app, 'tools/call', { name: 'note_get', arguments: { noteId: 'n1', fields } });
    expect(status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/id, title, body, done/);
    expect(calls).toEqual([]);
  });

  it('refuses a non-string entry in-band, without coercing it', async () => {
    const { app, calls } = mount(row);
    const { status, body } = await rpc(app, 'tools/call', {
      name: 'note_get',
      arguments: { noteId: 'n1', fields: [{ toString: null }] },
    });
    expect(status).toBe(200);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toMatch(/id, title, body, done/);
    expect(calls).toEqual([]);
  });

  it('keeps a column named `__proto__` as an own property', async () => {
    const proto = z.object({ id: z.string(), ['__proto__']: z.string() });
    const app = new Hono();
    const entry = Object.defineProperty({ id: 'a' }, '__proto__', { value: 'p', enumerable: true });
    mountOperations(app, { 'p/get': { summary: 'p', output: proto, http: { method: 'GET', path: '/p' } } } as const, async () => {
      return { invoke: async () => entry } as any;
    });
    const { body } = await rpc(app, 'tools/call', { name: 'p_get', arguments: { fields: ['__proto__'] } });
    expect(body.result.content[0].text).toContain('"__proto__":"p"');
  });

  it('hands a vertical-declared `fields` input to the operation untouched', async () => {
    const { app, calls } = mount(row);
    await rpc(app, 'tools/call', { name: 'note_own-fields', arguments: { fields: 'abc' } });
    expect(calls[0]!.input).toEqual({ fields: 'abc' });
  });
});
