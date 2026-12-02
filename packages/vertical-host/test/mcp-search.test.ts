/**
 * The code-mode endpoint's `search` (#3705, `docs/rfc/mcp-code-mode.md` §4), driven as a client
 * drives it: real JSON-RPC envelopes through a mounted Hono app. What it must hold: it is off unless
 * asked for and leaves `/api/mcp` as it was; it answers only reads the caller could call, failing
 * closed where `tools/list` shows everything; ids are the tool names `/api/mcp` takes; and an answer
 * is bounded whatever the app declares. `mcp-search-kernel.test.ts` holds the same visibility against
 * a real `SqliteScopeHost`.
 */
import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { z, mcpResourceOf } from '@substrat-run/contracts';
import { mountOperations } from '../src/operations-routes.js';
import { setMcpDelegation, type McpDelegation } from '../src/mcp.js';
import { MCP_SEARCH_LIMIT_DEFAULT, MCP_SEARCH_LIMIT_MAX, tsSignatureOf } from '../src/mcp-search.js';

const ORIGIN = 'https://desk.example';

const operations = {
  'desk/list-tickets': {
    summary: 'Tickets in the queue, newest first',
    permission: 'desk:read',
    input: z.object({ status: z.enum(['open', 'closed']).optional() }),
    output: z.object({ id: z.string(), subject: z.string(), assignee: z.string().nullable() }),
    paged: { sortKey: 'id', total: true },
    http: { method: 'GET', path: '/tickets' },
  },
  'desk/get-ticket': {
    summary: 'One ticket with its replies',
    permission: 'desk:read',
    input: z.object({ ticketId: z.string() }),
    http: { method: 'GET', path: '/tickets/{ticketId}' },
  },
  'desk/agent-workload': {
    summary: 'Open tickets per agent',
    permission: 'desk:admin',
    http: { method: 'GET', path: '/workload' },
  },
  'desk/close-ticket': {
    summary: 'Close a ticket',
    permission: 'desk:write',
    input: z.object({ ticketId: z.string() }),
    http: { method: 'POST', path: '/tickets/{ticketId}/close' },
  },
  'desk/status': { summary: 'Whether the desk is open', http: { method: 'GET', path: '/status' } },
} as const;

type Held = (() => Promise<string[]>) | undefined;

/** A desk whose stub answers `held` as `heldPermissions` (absent when undefined), optionally delegated. */
function desk(opts: { held?: Held; delegation?: McpDelegation; code?: boolean; ops?: Record<string, object> } = {}) {
  const app = new Hono();
  const invoked: string[] = [];
  mountOperations(
    app,
    opts.ops ?? operations,
    async (c) => {
      if (opts.delegation) setMcpDelegation(c, opts.delegation);
      return {
        invoke: async (name: string) => {
          invoked.push(name);
          return {};
        },
        ...(opts.held ? { heldPermissions: opts.held } : {}),
      } as never;
    },
    opts.code === false ? {} : { mcp: { code: {} } },
  );
  return { app, invoked };
}

async function rpc(app: Hono, path: string, method: string, params?: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** `search`'s answer, parsed; or its refusal text. */
async function search(app: Hono, args: Record<string, unknown>) {
  const { body } = await rpc(app, '/api/mcp/code', 'tools/call', { name: 'search', arguments: args });
  const text = body.result.content[0].text as string;
  return body.result.isError ? { refused: text } : (JSON.parse(text) as { total: number; results: any[] });
}

const ids = async (app: Hono, query = '') => ((await search(app, { query })) as { results: { id: string }[] }).results.map((r) => r.id);

const ALL = async () => ['desk:read', 'desk:write', 'desk:admin'];

describe('the code-mode endpoint', () => {
  it('is off unless asked for, and asking for it leaves /api/mcp as it was', async () => {
    const off = desk({ held: ALL, code: false }).app;
    expect((await off.request(`${ORIGIN}/api/mcp/code`, { method: 'POST', body: '{}' })).status).toBe(404);

    const on = desk({ held: ALL }).app;
    const list = async (app: Hono) => (await rpc(app, '/api/mcp', 'tools/list', {})).body.result.tools;
    expect(await list(on)).toEqual(await list(off));
  });

  it('lists one tool, search, marked read-only', async () => {
    const { body } = await rpc(desk({ held: ALL }).app, '/api/mcp/code', 'tools/list', {});
    expect(body.result.tools.map((t: { name: string }) => t.name)).toEqual(['search']);
    expect(body.result.tools[0].annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
  });

  it('answers ranked reads with the ids /api/mcp takes, and signatures from the declarations; never a write', async () => {
    const { app, invoked } = desk({ held: ALL });
    const found = (await search(app, { query: 'tickets in the queue' })) as { total: number; results: any[] };
    expect(found.results[0]).toEqual({
      id: 'desk_list-tickets',
      kind: 'read',
      summary: 'Tickets in the queue, newest first',
      input: expect.stringContaining('status?: "open" | "closed"'),
      output: '{ entries: { id: string; subject: string; assignee: string | null }[]; nextCursor: string | null; total: number }',
    });
    expect(found.results.map((r) => r.id)).not.toContain('desk_close-ticket');
    // An empty query lists every read the caller may call, in name order.
    expect(await ids(app)).toEqual(['desk_agent-workload', 'desk_get-ticket', 'desk_list-tickets', 'desk_status']);
    // The id is the tool `/api/mcp` dispatches; searching invoked nothing.
    expect(invoked).toEqual([]);
    await rpc(app, '/api/mcp', 'tools/call', { name: found.results[0].id, arguments: {} });
    expect(invoked).toEqual(['desk/list-tickets']);
  });

  it.each([
    ['holds desk:read: its reads and the keyless one', async () => ['desk:read'], undefined, ['desk_get-ticket', 'desk_list-tickets', 'desk_status']],
    ['holds nothing: only the keyless one', async () => [], undefined, ['desk_status']],
    ['a stub that cannot say: only the keyless one (tools/list would show all)', undefined, undefined, ['desk_status']],
    ['a read that fails: only the keyless one', async () => { throw new Error('down'); }, undefined, ['desk_status']],
    ['delegated: only what the scope reaches, never a keyless one', ALL, { actor: 'helpdesk', scope: ['desk:admin'] }, ['desk_agent-workload']],
  ] as const)('shows only what the caller could call — %s', async (_case, held, delegation, expected) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { app } = desk({ held: held as Held, ...(delegation ? { delegation: delegation as McpDelegation } : {}) });
      expect(await ids(app)).toEqual(expected);
      // And a query naming a hidden operation finds nothing, and counts nothing.
      expect(await search(app, { query: 'agent workload close' })).toMatchObject({
        total: (expected as readonly string[]).includes('desk_agent-workload') ? 1 : 0,
      });
    } finally {
      logged.mockRestore();
    }
  });

  it('is bounded: limit defaults, refuses above the maximum, and the query and arguments are held', async () => {
    const many = Object.fromEntries(
      Array.from({ length: MCP_SEARCH_LIMIT_MAX + 5 }, (_, i) => [
        `bulk/read-${String(i).padStart(2, '0')}`,
        { summary: `Report ${i}`, http: { method: 'GET', path: `/r/${i}` } },
      ]),
    );
    const { app } = desk({ ops: many });
    const first = (await search(app, { query: 'report' })) as { total: number; results: unknown[] };
    expect(first.total).toBe(MCP_SEARCH_LIMIT_MAX + 5);
    expect(first.results).toHaveLength(MCP_SEARCH_LIMIT_DEFAULT);
    expect(((await search(app, { query: 'report', limit: MCP_SEARCH_LIMIT_MAX })) as { results: unknown[] }).results).toHaveLength(MCP_SEARCH_LIMIT_MAX);
    expect(await search(app, { query: 'report', limit: MCP_SEARCH_LIMIT_MAX + 1 })).toEqual({ refused: expect.stringMatching(/limit/) });
    expect(await search(app, { query: 'x'.repeat(201) })).toEqual({ refused: expect.stringMatching(/query/) });
    expect(await search(app, { query: 'report', code: 'return 1' })).toEqual({ refused: expect.stringMatching(/Unknown argument: code/) });
  });

  it('cuts a long signature at its budget', () => {
    const wide = { type: 'object', properties: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field${i}`, { type: 'string' }])) };
    const cut = tsSignatureOf(wide, 60);
    expect(cut).toHaveLength(60);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('is its own protected resource: a token for /api/mcp is refused there, with a challenge naming its document', async () => {
    const b64 = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '');
    const forMcp = `Bearer ${b64({ alg: 'ES256' })}.${b64({ aud: mcpResourceOf(ORIGIN) })}.c2ln`;
    const { app } = desk({ held: ALL });
    const res = await app.request(`${ORIGIN}/api/mcp/code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: forMcp },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/api/mcp/code`);
    const doc = await app.request(`${ORIGIN}/.well-known/oauth-protected-resource/api/mcp/code`);
    expect(((await doc.json()) as { resource: string }).resource).toBe(mcpResourceOf(ORIGIN, '/api/mcp/code'));
  });

  it('refuses a mount whose operation answers at the code endpoint', () => {
    const clash = { 'desk/code': { summary: 'x', http: { method: 'POST', path: '/mcp/code' } } };
    expect(() => desk({ ops: clash })).toThrow(/\/api\/mcp\/code/);
    expect(() => desk({ ops: clash, code: false })).not.toThrow();
  });
});
