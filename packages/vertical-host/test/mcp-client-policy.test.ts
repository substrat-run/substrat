/**
 * The client policy on the code-mode endpoint (#3705, `docs/rfc/mcp-code-mode.md` §6): what `search`
 * shows is the deployment's policy for the MCP client ∩ the delegated scope ∩ what the person holds,
 * decided before anything is ranked. It fails closed where the client cannot be known, and
 * `/api/mcp` is not held to it. `mcp-client-policy-kernel.test.ts` holds the same intersection
 * against a real `SqliteScopeHost`, across tenants.
 */
import { describe, expect, it, vi } from 'vitest';
import { Hono, type Context } from 'hono';
import { mcpResourceOf } from '@substrat-run/contracts';
import { mountOperations } from '../src/operations-routes.js';
import { mcpScopeOptions, type McpClientPolicies, type McpDelegation, type MountMcpOptions } from '../src/mcp.js';

const ORIGIN = 'https://desk.example';
const CODE_RESOURCE = mcpResourceOf(ORIGIN, '/api/mcp/code');

const operations = {
  'desk/list-tickets': { summary: 'Tickets in the queue', permission: 'desk:read', http: { method: 'GET', path: '/tickets' } },
  'desk/get-ticket': { summary: 'One ticket with its replies', permission: 'desk:read', http: { method: 'GET', path: '/tickets/{ticketId}' } },
  'desk/agent-workload': { summary: 'Open tickets per agent', permission: 'desk:admin', http: { method: 'GET', path: '/workload' } },
  'desk/close-ticket': { summary: 'Close a ticket', permission: 'desk:write', http: { method: 'POST', path: '/tickets/{ticketId}/close' } },
  'desk/status': { summary: 'Whether the desk is open', http: { method: 'GET', path: '/status' } },
} as const;

const READS = ['desk_agent-workload', 'desk_get-ticket', 'desk_list-tickets', 'desk_status'];
const EVERY_KEY = ['desk:read', 'desk:write', 'desk:admin'];

interface Caller {
  /** What the verifier resolved: the client the bearer names, and a delegation. */
  client?: string;
  delegation?: McpDelegation;
  held?: readonly string[];
}

/** A desk whose `resolveStub` hands `caller` over the way a vertical does, with `mcpScopeOptions`. */
function desk(clientPolicy: NonNullable<MountMcpOptions['code']>['clientPolicy'], caller: Caller = {}) {
  const app = new Hono();
  const invoked: string[] = [];
  let heldReads = 0;
  mountOperations(
    app,
    operations,
    async (c) => {
      mcpScopeOptions(c, caller);
      return {
        invoke: async (name: string) => {
          invoked.push(name);
          return {};
        },
        heldPermissions: async () => {
          heldReads++;
          return [...(caller.held ?? EVERY_KEY)];
        },
      } as never;
    },
    { mcp: { code: clientPolicy === undefined ? {} : { clientPolicy } } },
  );
  return { app, invoked, heldReads: () => heldReads };
}

async function rpc(app: Hono, path: string, method: string, params: unknown, headers: Record<string, string> = {}) {
  const res = await app.request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()) as any;
}

/** What `search` answers: the ids, and the count among what the caller may see. */
async function search(app: Hono, query = '', headers: Record<string, string> = {}) {
  const body = await rpc(app, '/api/mcp/code', 'tools/call', { name: 'search', arguments: { query } }, headers);
  const answer = JSON.parse(body.result.content[0].text) as { total: number; results: { id: string }[] };
  return { total: answer.total, ids: answer.results.map((r) => r.id) };
}

/** An unsigned bearer for the code endpoint, naming `azp`: the mount reads it, the fake resolver verifies nothing. */
const bearerNaming = (azp: string) => {
  const b64 = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return { authorization: `Bearer ${b64({ alg: 'none' })}.${b64({ sub: 'user-1', aud: CODE_RESOURCE, azp })}.sig` };
};

const POLICY: McpClientPolicies = {
  clients: {
    claude: { read: ['desk:read'] },
    copilot: { read: ['desk:read', 'desk:admin'] },
    'status-board': { read: ['desk/status'] },
    reporting: { read: 'all' },
  },
};

describe('search shows the client policy ∩ the delegated scope ∩ what the person holds', () => {
  const rows: { case: string; policy: McpClientPolicies | undefined; caller: Caller; shown: string[] }[] = [
    { case: 'no policy: every read the person holds', policy: undefined, caller: { client: 'claude' }, shown: READS },
    { case: 'a listed client, by key', policy: POLICY, caller: { client: 'claude' }, shown: ['desk_get-ticket', 'desk_list-tickets'] },
    { case: 'a listed client, by operation name (a keyless read)', policy: POLICY, caller: { client: 'status-board' }, shown: ['desk_status'] },
    { case: "an unlisted client: the default, all reads (Q4's recommendation)", policy: POLICY, caller: { client: 'other' }, shown: READS },
    { case: 'an unlisted client, unlisted set to nothing', policy: { ...POLICY, unlisted: { read: [] } }, caller: { client: 'other' }, shown: [] },
    { case: 'no client at all (a cookie session) is unlisted', policy: { ...POLICY, unlisted: { read: [] } }, caller: {}, shown: [] },
    { case: 'a client id that is an Object prototype name is only an unlisted client', policy: POLICY, caller: { client: 'constructor' }, shown: READS },
    {
      case: 'the policy ∩ the delegated scope',
      policy: POLICY,
      caller: { client: 'copilot', delegation: { actor: 'copilot', scope: ['desk:read'] } },
      shown: ['desk_get-ticket', 'desk_list-tickets'],
    },
    {
      case: 'the delegated scope ∩ the policy: a key delegated but outside the policy',
      policy: POLICY,
      caller: { client: 'claude', delegation: { actor: 'claude', scope: ['desk:admin'] } },
      shown: [],
    },
    { case: 'the policy ∩ what the person holds', policy: POLICY, caller: { client: 'copilot', held: ['desk:admin'] }, shown: ['desk_agent-workload'] },
    {
      case: 'all three',
      policy: POLICY,
      caller: { client: 'reporting', delegation: { actor: 'reporting', scope: ['desk:read', 'desk:admin'] }, held: ['desk:read'] },
      shown: ['desk_get-ticket', 'desk_list-tickets'],
    },
  ];

  it.each(rows)('$case', async ({ policy, caller, shown }) => {
    const { app, invoked } = desk(policy, caller);
    expect(await search(app)).toEqual({ total: shown.length, ids: shown });
    expect(invoked).toEqual([]);
  });

  it('never finds or counts a read the policy hides, named outright', async () => {
    const { app } = desk(POLICY, { client: 'claude' });
    expect(await search(app, 'workload per agent')).toEqual({ total: 0, ids: [] });
  });

  it("reads no person's keys for a client the policy admits nothing for", async () => {
    const d = desk({ clients: { claude: { read: [] } } }, { client: 'claude' });
    expect(await search(d.app)).toEqual({ total: 0, ids: [] });
    expect(d.heldReads()).toBe(0);
  });

  it('reads the policy per request, from the request: one deployment answering for several installs', async () => {
    const perInstall = (c: Context): McpClientPolicies | undefined =>
      c.req.header('x-install') === 'acme' ? { clients: { claude: { read: ['desk/status'] } } } : undefined;
    const { app } = desk(perInstall, { client: 'claude' });
    expect((await search(app, '', { 'x-install': 'acme' })).ids).toEqual(['desk_status']);
    // `undefined` is no client ceiling for that request.
    expect((await search(app, '', { 'x-install': 'tenant-a' })).ids).toEqual(READS);
  });
});

describe('the client policy fails closed', () => {
  it('shows nothing to a bearer naming a client the vertical never handed over', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // The resolver hands over no client (`caller` has none), but the bearer names one.
      expect(await search(desk(POLICY).app, '', bearerNaming('claude'))).toEqual({ total: 0, ids: [] });
      expect(errors).toHaveBeenCalledWith(JSON.stringify({ host: 'mcp-client-unhanded' }));
      // Without a policy, nothing is held to a client, so nothing changes.
      expect((await search(desk(undefined).app, '', bearerNaming('claude'))).ids).toEqual(READS);
    } finally {
      errors.mockRestore();
    }
  });

  it('shows nothing when the policy cannot be read, and nothing for a malformed one', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const failing = desk(() => {
        throw new Error('configuration unreadable');
      }, { client: 'claude' });
      expect(await search(failing.app)).toEqual({ total: 0, ids: [] });
      expect(errors).toHaveBeenCalledWith(JSON.stringify({ host: 'mcp-client-policy-failed', code: 'Error' }));
      const malformed = desk({ clients: { claude: { read: 'desk:read' as never } } }, { client: 'claude' });
      expect(await search(malformed.app)).toEqual({ total: 0, ids: [] });
    } finally {
      errors.mockRestore();
    }
  });
});

describe('/api/mcp is not held to the client policy', () => {
  it('lists and calls exactly what it did without one', async () => {
    const strict = desk({ clients: {}, unlisted: { read: [] } }, { client: 'claude' });
    const none = desk(undefined, { client: 'claude' });
    const list = async (app: Hono) => (await rpc(app, '/api/mcp', 'tools/list', {})).result.tools;
    expect(await list(strict.app)).toEqual(await list(none.app));
    await rpc(strict.app, '/api/mcp', 'tools/call', { name: 'desk_agent-workload', arguments: {} });
    expect(strict.invoked).toEqual(['desk/agent-workload']);
    // The code endpoint's own tool list is unchanged by a policy too: one tool, search.
    expect((await rpc(strict.app, '/api/mcp/code', 'tools/list', {})).result.tools.map((t: { name: string }) => t.name)).toEqual(['search']);
  });
});
