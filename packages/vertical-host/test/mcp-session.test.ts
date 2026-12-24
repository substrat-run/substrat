/** Who is calling and which session (#4736): the client's own word, bounded, read in `resolveStub`. */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from '@substrat-run/contracts';
import { mcpClientOf, MCP_SESSION_HEADER, type McpClient } from '../src/mcp.js';
import { mountOperations } from '../src/operations-routes.js';

const ORIGIN = 'https://desk.example';
const operations = {
  'desk/get-ticket': { summary: 'One', input: z.object({ ticketId: z.string() }), http: { method: 'GET', path: '/tickets/{ticketId}' } },
} as const;

function desk() {
  const seen: (McpClient | null)[] = [];
  const app = new Hono();
  mountOperations(
    app,
    operations,
    async (c) => {
      seen.push(mcpClientOf(c));
      return { heldPermissions: async () => [], invoke: async () => ({ id: 't1' }) } as never;
    },
    { mcp: {} },
  );
  return { app, seen };
}

const post = (app: Hono, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`${ORIGIN}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer opaque', ...headers },
    body: JSON.stringify(body),
  });

const init = (clientInfo: unknown) => ({
  jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo },
});

describe('mcpClientOf', () => {
  it('hands the vertical the client from initialize, and again on every call that echoes the session', async () => {
    const { app, seen } = desk();
    const hello = await post(app, init({ name: 'agent', version: '1.2.3' }));
    const id = hello.headers.get(MCP_SESSION_HEADER)!;
    expect(id).toBeTruthy();
    expect(seen[0]).toMatchObject({ sessionId: id, clientInfo: { name: 'agent', version: '1.2.3' }, protocolVersion: '2025-06-18' });

    await post(app, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { [MCP_SESSION_HEADER]: id });
    expect(seen[1]).toEqual(seen[0]);
    // Another initialize is another session.
    const other = (await post(app, init({ name: 'agent', version: '1.2.3' }))).headers.get(MCP_SESSION_HEADER);
    expect(other).not.toBe(id);
  });

  it('reads a 2026-07-28 client from every request, and sees nothing outside resolveStub', async () => {
    const { app, seen } = desk();
    const meta = {
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'modern', version: '9' },
      'io.modelcontextprotocol/clientCapabilities': {},
    };
    await post(app, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } }, { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' });
    expect(seen[0]).toEqual({ clientInfo: { name: 'modern', version: '9' }, protocolVersion: '2026-07-28' });
  });

  it('bounds what the client says and strips control characters', async () => {
    const { app, seen } = desk();
    const res = await post(app, init({ name: `a\nb${'x'.repeat(5000)}`, version: 'v'.repeat(5000), extra: 'y'.repeat(100000) }));
    const info = seen[0]?.clientInfo;
    expect(info?.name).toHaveLength(128);
    expect(info?.name).not.toMatch(/\n/);
    expect(info?.version).toHaveLength(64);
    expect(res.headers.get(MCP_SESSION_HEADER)!.length).toBeLessThan(1024);
  });

  it('keeps the echoed session when _meta names the client, and a revision with no name', async () => {
    const { app, seen } = desk();
    const id = (await post(app, init({ name: '\uD800'.repeat(128), version: '1' }))).headers.get(MCP_SESSION_HEADER)!;
    expect(id.length).toBeLessThan(400);
    const meta = { 'io.modelcontextprotocol/clientInfo': { name: 'modern', version: '9' } };
    await post(app, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta } }, { [MCP_SESSION_HEADER]: id });
    expect(seen[1]).toMatchObject({ sessionId: id, clientInfo: { name: 'modern', version: '9' } });
    await post(app, { jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
    expect(seen[2]).toEqual({ protocolVersion: '2026-07-28' });
  });

  it('does not read an id it did not issue, a forged one, or an oversized one', async () => {
    const { app, seen } = desk();
    for (const bad of ['abc', 'm1.!!!not-base64', `m1.${btoa('{"n":"x"}')}`, `m1.${'A'.repeat(5000)}`]) {
      await post(app, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { [MCP_SESSION_HEADER]: bad });
    }
    expect(seen).toEqual([{}, {}, {}, {}]);
  });
});
