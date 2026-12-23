/**
 * Which protocol revisions the MCP endpoint speaks, and that sign-in comes before that question
 * (#4841). Driven as a client drives it, on both endpoints: `/api/mcp` and the code-mode one.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { MCP_LINE_RESOURCE_HEADER, z } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { withInvocationLog, type InvocationLogLine } from '../src/invocation-log.js';
import { MCP_PROTOCOL_VERSIONS } from '../src/mcp.js';
import { mountOperations } from '../src/operations-routes.js';
import { ENV, routed } from './routed.js';

const ORIGIN = 'https://desk.example';
const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {},
};

const operations = {
  'desk/get-ticket': {
    summary: 'One ticket',
    input: z.object({ ticketId: z.string() }),
    http: { method: 'GET', path: '/tickets/{ticketId}' },
  },
} as const;

/** A desk that answers 401 without a bearer, as a vertical's `resolveStub` does. */
function desk(mcp: object = {}) {
  const invoked: unknown[] = [];
  const app = new Hono();
  mountOperations(
    app,
    operations,
    async (c) => {
      if (!c.req.header('authorization')) throw new HTTPException(401, { message: 'sign in' });
      return {
        heldPermissions: async () => [],
        invoke: async (_name: string, input: unknown) => {
          invoked.push(input);
          return { id: 't1' };
        },
      } as never;
    },
    { mcp: { code: { instructions: 'Search first.' }, instructions: 'One at a time.', ...mcp } },
  );
  return { app, invoked };
}

/** Each endpoint, and a call to the one tool it lists that every desk has. */
const ENDPOINTS = [
  { path: '/api/mcp', tool: 'desk_get-ticket', args: { ticketId: 't1' }, instructions: 'One at a time.', invokes: 1 },
  { path: '/api/mcp/code', tool: 'search', args: { query: 'ticket' }, instructions: 'Search first.', invokes: 0 },
];

async function post(app: Hono, path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer opaque', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text === '' ? null : (JSON.parse(text) as any) };
}

/** A request as a 2026-07-28 client sends it: its metadata in the body, mirrored into headers. */
function modern(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return [
    { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: META } },
    {
      'MCP-Protocol-Version': MODERN,
      'Mcp-Method': method,
      ...(typeof params['name'] === 'string' ? { 'Mcp-Name': params['name'] } : {}),
      ...headers,
    },
  ] as const;
}

describe.each(ENDPOINTS)('$path', ({ path, tool, args, instructions, invokes }) => {
  it.each([undefined, ...LEGACY, MODERN, '2099-01-01'])('asks an anonymous caller to sign in, whatever version it names: %s', async (version) => {
    const { app } = desk();
    const res = await app.request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(version ? { 'MCP-Protocol-Version': version } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource${path}"`);
  });

  it.each(LEGACY)('serves a %s client from its handshake to a tool call', async (version) => {
    const { app, invoked } = desk();
    const hello = await post(app, path, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version } });
    expect(hello.body.result).toMatchObject({ protocolVersion: version, instructions });
    const pin = { 'MCP-Protocol-Version': version };
    expect((await post(app, path, { jsonrpc: '2.0', method: 'notifications/initialized' }, pin)).status).toBe(202);
    const list = await post(app, path, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, pin);
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toContain(tool);
    // Nothing of the later revision reaches a client of an earlier one.
    expect(Object.keys(list.body.result)).toEqual(['tools']);
    const call = await post(app, path, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: tool, arguments: args } }, pin);
    expect(Object.keys(call.body.result)).toEqual(['content']);
    expect(invoked).toHaveLength(invokes);
  });

  it('serves a 2026-07-28 client with no handshake', async () => {
    const { app, invoked } = desk();
    const identity = { 'io.modelcontextprotocol/serverInfo': { name: 'desk', version: '0' } };

    const discover = await post(app, path, ...modern('server/discover'));
    expect(discover.status).toBe(200);
    expect(discover.body).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: {
        resultType: 'complete',
        supportedVersions: [MODERN, ...LEGACY],
        capabilities: { tools: { listChanged: false } },
        instructions,
        ttlMs: 0,
        cacheScope: 'private',
        _meta: identity,
      },
    });

    const list = await post(app, path, ...modern('tools/list'));
    expect(list.body.result).toMatchObject({ resultType: 'complete', ttlMs: 0, cacheScope: 'private', _meta: identity });
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toContain(tool);

    const call = await post(app, path, ...modern('tools/call', { name: tool, arguments: args }));
    expect(call.status).toBe(200);
    expect(call.body.result).toEqual({ resultType: 'complete', content: [expect.objectContaining({ type: 'text' })], _meta: identity });
    expect(invoked).toHaveLength(invokes);
  });

  it('refuses a signed-in caller’s unknown version before anything runs, naming what it speaks', async () => {
    const { app, invoked } = desk();
    const res = await post(app, path, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: tool, arguments: args } }, { 'MCP-Protocol-Version': '2099-01-01' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ id: 4, error: { code: -32022, data: { supported: [...MCP_PROTOCOL_VERSIONS], requested: '2099-01-01' } } });
    expect(invoked).toEqual([]);
  });
});

describe('a 2026-07-28 request is judged before it is dispatched', () => {
  const call = modern('tools/call', { name: 'desk_get-ticket', arguments: { ticketId: 't1' } });
  const without = (key: string) => {
    const { [key]: _dropped, ...rest } = META as Record<string, unknown>;
    return { ...call[0], params: { ...call[0].params, _meta: rest } };
  };
  const { 'Mcp-Method': _method, ...noMethod } = call[1] as Record<string, string>;
  const { 'Mcp-Name': _name, ...noName } = call[1] as Record<string, string>;

  it.each<[string, unknown, Record<string, string>, number, number]>([
    ['no version header', call[0], { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'desk_get-ticket' }, 400, -32020],
    ['a version header the body contradicts', call[0], { ...call[1], 'MCP-Protocol-Version': '2025-11-25' }, 400, -32020],
    ['no Mcp-Method', call[0], noMethod, 400, -32020],
    ['another Mcp-Method', call[0], { ...call[1], 'Mcp-Method': 'tools/list' }, 400, -32020],
    ['no Mcp-Name', call[0], noName, 400, -32020],
    ['another Mcp-Name', call[0], { ...call[1], 'Mcp-Name': 'desk_other' }, 400, -32020],
    ['an Mcp-Name that does not decode', call[0], { ...call[1], 'Mcp-Name': '=?base64?%%?=' }, 400, -32020],
    ['no version in the body', without('io.modelcontextprotocol/protocolVersion'), call[1], 400, -32602],
    ['no client capabilities', without('io.modelcontextprotocol/clientCapabilities'), call[1], 400, -32602],
    ['a batch', [call[0]], call[1], 400, -32600],
    ['a call with no id', { ...call[0], id: undefined }, call[1], 400, -32600],
    ['a null id', { ...call[0], id: null }, call[1], 400, -32600],
    ['a method it does not have', ...modern('ping'), 404, -32601],
  ])('%s', async (_what, body, headers, status, code) => {
    const { app, invoked } = desk();
    const res = await post(app, '/api/mcp', body, headers);
    expect([res.status, res.body.error.code]).toEqual([status, code]);
    expect(res.body).not.toHaveProperty('id', null);
    expect(invoked).toEqual([]);
  });

  it('reads a base64 Mcp-Name, and accepts a notification without a reply', async () => {
    const { app, invoked } = desk();
    const encoded = { ...call[1], 'Mcp-Name': `=?base64?${btoa('desk_get-ticket')}?=` };
    expect((await post(app, '/api/mcp', call[0], encoded)).status).toBe(200);
    expect(invoked).toEqual([{ ticketId: 't1' }]);
    expect((await post(app, '/api/mcp', { jsonrpc: '2.0', method: 'notifications/cancelled' }, { 'MCP-Protocol-Version': MODERN })).status).toBe(202);
  });
});

it('answers a handshake that asks for 2026-07-28 with the newest revision that has one', async () => {
  const res = await post(desk().app, '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: MODERN } }, { 'MCP-Protocol-Version': MODERN });
  expect(res.body.result.protocolVersion).toBe('2025-11-25');
});

it('speaks one settled revision to the person’s other apps, whatever its own caller speaks', async () => {
  const sent: string[] = [];
  const line: FetchLike = async (_url, init) => {
    const headers = init?.headers as Record<string, string>;
    sent.push(`${headers[MCP_LINE_RESOURCE_HEADER]} ${headers['mcp-protocol-version']}`);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [] } })) as never;
  };
  const resource = 'https://crm.example/api/mcp';
  const { app } = desk({ apps: { routes: () => [{ app: 'crm', resource }], token: async () => 't', fetch: line } });
  const params = { name: 'apps_call', arguments: { app: 'crm', tool: 'x' } };
  await post(app, '/api/mcp', ...modern('tools/call', params));
  await post(app, '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params }, { 'MCP-Protocol-Version': '2025-11-25' });
  // An app deployed before this one may know neither of the newer two.
  expect(sent).toEqual([`${resource} 2025-06-18`, `${resource} 2025-06-18`]);
});

describe('the invocation line says what was asked', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the version, the method and the error code, and never free text', async () => {
    const lines: InvocationLogLine[] = [];
    vi.spyOn(console, 'log').mockImplementation((value) => void lines.push(JSON.parse(String(value))));
    const { app } = desk();
    const worker = withInvocationLog({ fetch: (req) => app.fetch(req as Request) }, { routerSecret: () => ENV.ROUTER_SECRET, asyncLocalStorage: AsyncLocalStorage });
    const send = async (method: string, version: string, bearer = true) => {
      await worker.fetch!(
        new Request(`${ORIGIN}/api/mcp`, {
          method: 'POST',
          headers: { ...routed, 'content-type': 'application/json', 'MCP-Protocol-Version': version, ...(bearer ? { authorization: 'Bearer opaque' } : {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method }),
        }),
        ENV,
        {},
      );
      return lines.at(-1);
    };
    expect(await send('tools/list', '2099-01-01')).toMatchObject({ status: 400, mcp: { protocolVersion: '2099-01-01', method: 'tools/list', errorCode: -32022 } });
    expect(await send('tools/list', MODERN, false)).toMatchObject({ status: 401, mcp: { protocolVersion: MODERN, method: 'tools/list', errorCode: null } });
    expect((await send('not a method', 'a private value'))?.mcp).toEqual({ protocolVersion: 'other', method: 'other', errorCode: -32022 });
  });
});
