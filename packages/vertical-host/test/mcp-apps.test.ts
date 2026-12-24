/**
 * The person's other apps through the master's `/api/mcp` (#3360, decision 3): `apps_search` and
 * `apps_call`, over the internal MCP line, against the target's REAL mount. The line here is a fake
 * that checks what the master sends and hands it to the target's app as the router would, so what
 * the target decides (its bearer, what the person holds there) is what the master answers.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { MCP_LINE_RESOURCE_HEADER, MCP_LINE_URL, mcpResourceOf } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import { mountOperations } from '../src/operations-routes.js';
import { mcpScopeOptions, mountMcp, type McpDelegation } from '../src/mcp.js';
import { appsSearch, MCP_APPS_LINE_CALLS_MAX } from '../src/mcp-apps.js';

const HUB = 'https://hub.acme.example';
const CRM = mcpResourceOf('https://crm.acme.example', '/api/mcp');

const hubOperations = { 'hub/whoami': { summary: 'Who you are here', permission: 'hub:read', http: { method: 'GET', path: '/me' } } } as const;
const crmOperations = {
  'crm/list-customers': { summary: 'Customers, newest first', permission: 'crm:read', http: { method: 'GET', path: '/customers' } },
  'crm/delete-customer': { summary: 'Delete a customer', permission: 'crm:admin', http: { method: 'POST', path: '/customers/{customerId}/delete' } },
} as const;

/** The CRM app, mounted as any app is: it admits only the token minted for its own resource. */
function crm() {
  const app = new Hono();
  const invoked: { name: string; input: unknown }[] = [];
  mountOperations(app, crmOperations, async (c) => {
    if (c.req.header('authorization') !== `Bearer tok:${CRM}`) throw new HTTPException(401, { message: 'not a token for crm' });
    return {
      invoke: async (name: string, input: unknown) => {
        // The kernel's check, as the real host makes it: the person holds crm:read alone.
        if (name === 'crm/delete-customer') throw new HTTPException(403, { message: 'crm:admin is not held' });
        invoked.push({ name, input });
        return { customers: [{ id: 'c1' }] };
      },
      // The person holds crm:read there, not crm:admin: the target's own list shows the read alone.
      heldPermissions: async () => ['crm:read'],
    } as never;
  });
  return { app, invoked };
}

/** The master: its own tool, and the person's other apps from its register. */
function hub(options: { delegation?: McpDelegation; routes?: { app: string; resource: string }[]; refuse?: string } = {}) {
  const target = crm();
  const tokens: string[] = [];
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const line: FetchLike = async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    sent.push({ url, headers });
    // The router delivers to the app whose resource the header names; this one routes only CRM.
    if (url !== MCP_LINE_URL || headers[MCP_LINE_RESOURCE_HEADER] !== CRM) return new Response('{}', { status: 404 }) as never;
    return (await target.app.request(CRM, {
      method: 'POST',
      headers: { authorization: headers['authorization']!, 'content-type': 'application/json', 'mcp-protocol-version': headers['mcp-protocol-version']! },
      body: init?.body as string,
    })) as never;
  };
  const app = new Hono();
  mountMcp(
    app,
    hubOperations,
    async (c) => {
      mcpScopeOptions(c, options.delegation ? { delegation: options.delegation } : {});
      return { invoke: async () => ({ me: 'ada' }), heldPermissions: async () => ['hub:read'] } as never;
    },
    {
      apps: {
        routes: () => options.routes ?? [{ app: 'crm', resource: CRM }],
        token: async (_c, resource) => {
          tokens.push(resource);
          if (options.refuse) throw Object.assign(new Error('refused'), { code: options.refuse });
          return `tok:${resource}`;
        },
        fetch: line,
      },
    },
  );
  return { app, target, tokens, sent };
}

async function rpc(app: Hono, method: string, params: unknown) {
  const res = await app.request(`${HUB}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()) as any;
}
/** One request carrying a batch of `apps_call`s, as a client that still batches sends it. */
async function batchOfCalls(app: Hono, count: number) {
  const batch = Array.from({ length: count }, (_, i) => ({
    jsonrpc: '2.0',
    id: i,
    method: 'tools/call',
    params: { name: 'apps_call', arguments: { app: 'crm', tool: 'crm_list-customers' } },
  }));
  const res = await app.request(`${HUB}/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch) });
  return (await res.json()) as any[];
}
const callTool = (app: Hono, name: string, args: unknown) => rpc(app, 'tools/call', { name, arguments: args });
const answerOf = (body: any) => JSON.parse(body.result.content[0].text);

describe("the person's other apps on the master's MCP endpoint (#3360)", () => {
  it('lists apps_search and apps_call beside its own tools, and offers neither to a delegated caller', async () => {
    const names = async (app: Hono) => (await rpc(app, 'tools/list', {})).result.tools.map((t: { name: string }) => t.name);
    expect(await names(hub().app)).toEqual(['hub_whoami', 'apps_search', 'apps_call']);
    const delegated = hub({ delegation: { actor: 'helpdesk', scope: ['hub:read'] } });
    expect(await names(delegated.app)).toEqual(['hub_whoami']);
    expect((await callTool(delegated.app, 'apps_call', { app: 'crm', tool: 'crm_list-customers' })).error.message).toBe('Unknown tool: apps_call');
    expect(delegated.tokens).toEqual([]);
  });

  it('searches what the person may call in each app, as that app lists it, over the line with a token for it alone', async () => {
    const w = hub();
    const answer = answerOf(await callTool(w.app, 'apps_search', { query: 'customers' }));
    expect(answer).toEqual({
      apps: ['crm'],
      total: 1,
      results: [{ app: 'crm', id: 'crm_list-customers', kind: 'read', summary: 'Customers, newest first', input: expect.any(String) }],
    });
    expect(w.tokens).toEqual([CRM]);
    expect(w.sent).toEqual([
      {
        url: MCP_LINE_URL,
        headers: expect.objectContaining({ authorization: `Bearer tok:${CRM}`, [MCP_LINE_RESOURCE_HEADER]: CRM }),
      },
    ]);
  });

  it('calls a tool in an app of the register, answered as the app answered it', async () => {
    const w = hub();
    const body = await callTool(w.app, 'apps_call', { app: 'crm', tool: 'crm_list-customers' });
    expect(body.result.isError).toBeUndefined();
    expect(JSON.parse(body.result.content[0].text)).toEqual({ customers: [{ id: 'c1' }] });
    expect(w.target.invoked.map((i) => i.name)).toEqual(['crm/list-customers']);
    // What the person may not do there, the app refuses, and the master says so.
    const refused = await callTool(w.app, 'apps_call', { app: 'crm', tool: 'crm_delete-customer', arguments: { customerId: 'c1' } });
    expect(refused.result.isError).toBe(true);
    expect(w.target.invoked).toHaveLength(1);
  });

  it.each([
    ['an app the register does not give the person', { app: 'billing', tool: 'billing_list' }, /No app "billing" here\. Your apps: crm\./],
    ['a resource named by the caller', { app: 'crm', tool: 'crm_list-customers', resource: 'https://evil.example/api/mcp' }, /Unknown argument: resource/],
  ])('refuses %s before any token is asked for', async (_label, args, message) => {
    const w = hub();
    const body = await callTool(w.app, 'apps_call', args);
    expect(body.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(message) }] });
    expect(w.tokens).toEqual([]);
    expect(w.sent).toEqual([]);
  });

  it('says why an app could not be reached, naming the issuer’s code and never a token', async () => {
    const w = hub({ refuse: 'invalid_target' });
    const call = await callTool(w.app, 'apps_call', { app: 'crm', tool: 'crm_list-customers' });
    expect(call.result).toMatchObject({ isError: true, content: [{ text: 'crm: no token for this app (invalid_target)' }] });
    const found = answerOf(await callTool(w.app, 'apps_search', { query: '' }));
    expect(found).toEqual({ apps: ['crm'], total: 0, results: [], unavailable: [{ app: 'crm', reason: 'no token for this app (invalid_target)' }] });
    expect(w.sent).toEqual([]);
  });

  it('refuses to mount when an operation already takes one of the two names', () => {
    expect(() =>
      mountMcp(new Hono(), { 'apps/search': { summary: 'Search apps', permission: 'apps:read', http: { method: 'GET', path: '/s' } } }, async () => ({}) as never, {
        apps: { routes: () => [], token: async () => '' },
      }),
    ).toThrow(/an operation's tool is named apps_search, which `apps` lists/);
  });

  it('ranks every app together before the limit, and keeps a name two apps share apart', async () => {
    // Two apps' own lists: billing's tool names "invoices" only in its summary, ledger's in its name.
    const lists: Record<string, { name: string; description: string }[]> = {
      'https://billing.test/api/mcp': [{ name: 'billing_report', description: 'Monthly invoices report' }, { name: 'shared_ping', description: 'Ping' }],
      'https://ledger.test/api/mcp': [{ name: 'ledger_invoices', description: 'All entries' }, { name: 'shared_ping', description: 'Ping' }],
    };
    const line = {
      routes: async () => [
        { app: 'billing', resource: 'https://billing.test/api/mcp' },
        { app: 'ledger', resource: 'https://ledger.test/api/mcp' },
      ],
      token: async (resource: string) => `tok:${resource}`,
      fetch: (async (_url: string, init?: { headers?: unknown }) => {
        const tools = lists[(init?.headers as Record<string, string>)[MCP_LINE_RESOURCE_HEADER]!]!.map((t) => ({ ...t, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }));
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools } }));
      }) as unknown as FetchLike,
      protocolVersion: '2025-06-18',
    };
    const search = async (args: Record<string, unknown>) => JSON.parse(((await appsSearch(line, { arguments: args })) as any).content[0].text);
    // The name match in the SECOND app takes the one slot over the first app's summary match.
    expect(await search({ query: 'invoices', limit: 1 })).toMatchObject({ total: 2, results: [{ app: 'ledger', id: 'ledger_invoices' }] });
    expect((await search({ query: 'ping' })).results.map((r: { app: string; id: string }) => `${r.app}/${r.id}`)).toEqual(['billing/shared_ping', 'ledger/shared_ping']);
  });

  it('asks for one token per app in a request, whatever the batch, a refusal included', async () => {
    const w = hub();
    const replies = await batchOfCalls(w.app, 30);
    expect(replies.every((r) => r.result.isError === undefined)).toBe(true);
    expect(w.tokens).toEqual([CRM]);
    const refused = hub({ refuse: 'invalid_target' });
    await batchOfCalls(refused.app, 30);
    expect(refused.tokens).toEqual([CRM]);
  });

  it('reaches other apps at most a set number of times in one request, and refuses a search wider than what is left', async () => {
    const w = hub();
    const replies = await batchOfCalls(w.app, MCP_APPS_LINE_CALLS_MAX + 2);
    expect(w.sent).toHaveLength(MCP_APPS_LINE_CALLS_MAX);
    expect(replies.slice(-2).map((r) => r.result)).toEqual([
      expect.objectContaining({ isError: true, content: [{ type: 'text', text: expect.stringMatching(/new request/) }] }),
      expect.objectContaining({ isError: true }),
    ]);
    const wide = hub({ routes: Array.from({ length: MCP_APPS_LINE_CALLS_MAX + 1 }, (_, i) => ({ app: `app${i}`, resource: CRM })) });
    const body = await callTool(wide.app, 'apps_search', { query: 'customers' });
    expect(body.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/"app"/) }] });
    expect(wide.tokens).toEqual([]);
  });

  it('searches a register of more than a hundred apps in one request', async () => {
    const routes = Array.from({ length: 120 }, (_, i) => ({ app: `app${i}`, resource: i === 0 ? CRM : `https://app${i}.acme.example/api/mcp` }));
    const w = hub({ routes });
    const answer = answerOf(await callTool(w.app, 'apps_search', { query: 'customers' }));
    expect(answer.apps).toHaveLength(120);
    expect(answer.results).toEqual([expect.objectContaining({ app: 'app0', id: 'crm_list-customers' })]);
    expect(w.tokens).toHaveLength(120);
    expect(w.sent).toHaveLength(120);
  });
});
