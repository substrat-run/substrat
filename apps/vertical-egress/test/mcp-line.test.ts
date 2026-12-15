import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_LINE_RESOURCE_HEADER, MCP_LINE_URL } from '@substrat-run/contracts';
import worker, { type Env, type OutboundPolicy } from '../src/worker.js';

/**
 * The egress worker's half of the internal MCP line (#3360): a call to the reserved address goes
 * to the router's line with the DISPATCH's caller, and never to the internet. Whether it is
 * delivered, and where, is the router's (`apps/router/test/mcp-line.test.ts`).
 */

const policy = (over: Partial<OutboundPolicy> = {}): OutboundPolicy => ({
  slug: 'acme/hub',
  tenant: '01JZ0000000000000000TENANT',
  hosts: [],
  scope: '01JZ0000000000000000CA11R2',
  calls: [],
  depth: 1,
  primary: true,
  ...over,
});

const envWith = (over: Partial<Env> = {}): Env => ({
  ROUTER: { fetch: async () => new Response('routed') } as unknown as Fetcher,
  PLATFORM_BASE_DOMAINS: 'substrat.run',
  ...over,
});

const send = (env: Env) =>
  worker.fetch(
    new Request(MCP_LINE_URL, {
      method: 'POST',
      headers: { authorization: 'Bearer a.b.c', [MCP_LINE_RESOURCE_HEADER]: 'https://crm.acme.example/api/mcp' },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    }),
    env,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the MCP line through egress (#3360)', () => {
  it('hands the request to the router with the dispatch’s caller and returns the answer as it came', async () => {
    const internet = vi.fn();
    vi.stubGlobal('fetch', internet);
    const seen: { caller: unknown; request: Request }[] = [];
    const PEER_CALLS = {
      invoke: vi.fn(),
      mcp: async (caller: unknown, request: Request) => {
        seen.push({ caller, request });
        return new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    };

    const res = await send(envWith({ PEER_CALLS, OUTBOUND_POLICY: policy() }));

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"jsonrpc":"2.0","id":1,"result":{}}');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.caller).toEqual({
      vertical: 'acme/hub',
      tenantId: '01JZ0000000000000000TENANT',
      scopeId: '01JZ0000000000000000CA11R2',
      depth: 1,
      primary: true,
    });
    expect(seen[0]!.request.headers.get(MCP_LINE_RESOURCE_HEADER)).toBe('https://crm.acme.example/api/mcp');
    expect(PEER_CALLS.invoke).not.toHaveBeenCalled();
    expect(internet).not.toHaveBeenCalled();
  });

  it('refuses a call with no caller identity without reaching the router', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mcp = vi.fn();

    const res = await send(envWith({ PEER_CALLS: { invoke: vi.fn(), mcp }, OUTBOUND_POLICY: policy({ scope: undefined }) }));

    expect(res.status).toBe(403);
    expect(mcp).not.toHaveBeenCalled();
  });

  it('answers unavailable when the router has no line, and a dispatch from an older router is never assumed live', async () => {
    const older = await send(envWith({ PEER_CALLS: { invoke: vi.fn() }, OUTBOUND_POLICY: policy() }));
    expect(older.status).toBe(503);

    const mcp = vi.fn(async (_caller: unknown, _request: Request) => new Response(null, { status: 204 }));
    await send(envWith({ PEER_CALLS: { invoke: vi.fn(), mcp }, OUTBOUND_POLICY: policy({ primary: undefined }) }));
    expect(mcp.mock.calls[0]![0]).toMatchObject({ primary: false });
  });
});
