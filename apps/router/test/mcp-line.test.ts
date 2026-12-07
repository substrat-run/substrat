import { describe, expect, it } from 'vitest';
import { MCP_LINE_RESOURCE_HEADER, mcpLineCaller, routeTarget, type McpLineCaller, type RouteTarget } from '@substrat-run/contracts';
import { decideMcpLine, type McpLineRefusal } from '../src/mcp-line.js';
import { handleMcpLine, type Env } from '../src/worker.js';

/**
 * The internal MCP line (#3360, decision 2). Two things in it are security boundaries, and each has
 * a test that fails when its one line is removed: the TENANT check (a master reaches only apps of
 * its own tenant) and the RESOURCE check (a token is delivered only to the one resource it names).
 */

const TENANT = '01JZ0000000000000000TENANT';
const OTHER_TENANT = '01JZTHEM000000000000000000';
const HUB_SCOPE = '01JZHB00000000000000000000';
const CRM_SCOPE = '01JZCRM0000000000000000000';
const CRM = 'https://crm.acme.example/api/mcp';
const HUB = 'https://hub.acme.example/api/mcp';
const RIVAL = 'https://crm.rival.example/api/mcp';
const PREVIEW = 'https://preview.acme.example/api/mcp';

const caller = (over: Partial<Pick<McpLineCaller, 'depth' | 'primary'>> = {}): McpLineCaller =>
  mcpLineCaller.parse({ vertical: 'acme/hub', tenantId: TENANT, scopeId: HUB_SCOPE, depth: 0, primary: true, ...over });

/** A JWT as the line reads it: only the payload matters, and the signature is never checked. */
const bearer = (payload: Record<string, unknown>): string =>
  `Bearer ${[{ alg: 'RS256' }, payload].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.')}.c2ln`;

const target = (over: { tenantId: string; scopeId: string; verticalSlug?: string; deploymentRef?: string; primary?: boolean }): RouteTarget =>
  routeTarget.parse({ verticalSlug: 'acme/crm', deploymentRef: 'crm-01', surface: 'app', region: null, ...over });

/** Every hostname the directory routes in these tests. `rival` is another tenant's app. */
const ROUTES: Record<string, RouteTarget> = {
  'crm.acme.example': target({ tenantId: TENANT, scopeId: CRM_SCOPE }),
  'hub.acme.example': target({ tenantId: TENANT, scopeId: HUB_SCOPE, verticalSlug: 'acme/hub', deploymentRef: 'hub-01' }),
  'crm.rival.example': target({ tenantId: OTHER_TENANT, scopeId: '01JZRVA0000000000000000000' }),
  'preview.acme.example': target({ tenantId: TENANT, scopeId: '01JZPRVW000000000000000000', primary: false }),
};
const resolve = async (hostname: string) => ROUTES[hostname];

describe('decideMcpLine — every gate (#3360)', () => {
  const refusals: [McpLineRefusal, number, Partial<Pick<McpLineCaller, 'depth' | 'primary'>>, string | null, string | null][] = [
    ['depth', 403, { depth: 4 }, CRM, bearer({ aud: CRM })],
    ['caller-not-primary', 403, { primary: false }, CRM, bearer({ aud: CRM })],
    ['bad-resource', 400, {}, null, bearer({ aud: CRM })],
    ['bad-resource', 400, {}, `${CRM}/`, bearer({ aud: `${CRM}/` })],
    ['bad-resource', 400, {}, 'http://crm.acme.example/api/mcp', bearer({ aud: 'http://crm.acme.example/api/mcp' })],
    ['bad-resource', 400, {}, 'https://crm.acme.example/api/orders', bearer({ aud: 'https://crm.acme.example/api/orders' })],
    ['bad-resource', 400, {}, 'https://CRM.acme.example/api/mcp', bearer({ aud: 'https://CRM.acme.example/api/mcp' })],
    ['no-token', 403, {}, CRM, null],
    ['no-token', 403, {}, CRM, 'Bearer opaque-token'],
    ['wrong-resource', 403, {}, CRM, bearer({ aud: HUB })],
    ['wrong-resource', 403, {}, CRM, bearer({ aud: [CRM, HUB] })],
    ['wrong-resource', 403, {}, CRM, bearer({ aud: RIVAL })],
    ['unknown-host', 404, {}, 'https://gone.acme.example/api/mcp', bearer({ aud: 'https://gone.acme.example/api/mcp' })],
    ['other-tenant', 404, {}, RIVAL, bearer({ aud: RIVAL })],
    ['target-not-primary', 403, {}, PREVIEW, bearer({ aud: PREVIEW })],
  ];

  it.each(refusals)('refuses %s (%i)', async (reason, status, over, resource, authorization) => {
    const decision = await decideMcpLine(caller(over), { resource, authorization }, resolve);
    expect(decision).toMatchObject({ outcome: 'refused', reason, status });
  });

  it('delivers a same-tenant call to the resource’s hostname, one hop deeper', async () => {
    const decision = await decideMcpLine(caller({ depth: 1 }), { resource: CRM, authorization: bearer({ aud: [CRM], act: { sub: 'hub' } }) }, resolve);
    expect(decision).toMatchObject({ outcome: 'deliver', hostname: 'crm.acme.example', resource: CRM, depth: 2, target: { scopeId: CRM_SCOPE } });
  });
});

/** A directory over `ROUTES`, counting reads, and a namespace recording what it dispatched. */
function world() {
  let reads = 0;
  const CONTROL_PLANE = {
    idFromName: () => 'id',
    get: () => ({
      readRoute: async (hostname: string) => {
        reads += 1;
        const t = ROUTES[hostname];
        return t
          ? {
              tenant_id: t.tenantId,
              scope_id: t.scopeId,
              vertical_slug: t.verticalSlug,
              surface: t.surface,
              region: null,
              deployment_ref: t.deploymentRef,
              primary: t.primary,
            }
          : undefined;
      },
    }),
  } as unknown as DurableObjectNamespace;
  const dispatched: { name: string; policy: Record<string, unknown>; request: Request }[] = [];
  const DISPATCH = {
    get: (name: string, _args: unknown, opts: { outbound: { OUTBOUND_POLICY: Record<string, unknown> } }) => ({
      fetch: async (request: Request) => {
        dispatched.push({ name, policy: opts.outbound.OUTBOUND_POLICY, request });
        return new Response('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}', { headers: { 'content-type': 'application/json' } });
      },
    }),
  };
  const env = { ROUTER_SECRET: 'shhh', MCP_LINE: 'on', CONTROL_PLANE, DISPATCH } as unknown as Env;
  return { env, dispatched, reads: () => reads };
}

const forward = (resource: string, authorization: string, extra: Record<string, string> = {}) =>
  new Request('https://mcp.substrat.internal/deliver', {
    method: 'POST',
    headers: { authorization, [MCP_LINE_RESOURCE_HEADER]: resource, 'content-type': 'application/json', ...extra },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });

describe('handleMcpLine (#3360)', () => {
  it('is closed unless switched on: nothing is resolved or dispatched', async () => {
    const w = world();
    const res = await handleMcpLine({ ...w.env, MCP_LINE: undefined }, caller(), forward(CRM, bearer({ aud: CRM })));
    expect(res.status).toBe(503);
    expect(w.reads()).toBe(0);
    expect(w.dispatched).toHaveLength(0);
  });

  it('delivers on the public path: the target is asserted by the router, and only the MCP headers go', async () => {
    const w = world();
    const token = bearer({ aud: CRM });
    const res = await handleMcpLine(
      w.env,
      caller({ depth: 1 }),
      forward(CRM, token, { 'mcp-protocol-version': '2025-06-18', cookie: 'sb_session=hub', 'x-substrat-tenant': OTHER_TENANT }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    expect(w.dispatched).toHaveLength(1);
    const { name, policy, request } = w.dispatched[0]!;
    expect(name).toBe('crm-01');
    expect(policy).toMatchObject({ tenant: TENANT, scope: CRM_SCOPE, depth: 2, primary: true });
    expect(request.method).toBe('POST');
    expect(request.url).toBe(CRM);
    expect(await request.text()).toBe('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    expect(request.headers.get('authorization')).toBe(token);
    expect(request.headers.get('mcp-protocol-version')).toBe('2025-06-18');
    expect(request.headers.get('x-substrat-tenant')).toBe(TENANT);
    expect(request.headers.get('x-substrat-scope')).toBe(CRM_SCOPE);
    expect(request.headers.get('cookie')).toBeNull();
    expect(request.headers.get(MCP_LINE_RESOURCE_HEADER)).toBeNull();
  });

  it('refuses another tenant’s app and dispatches nothing', async () => {
    const w = world();
    const res = await handleMcpLine(w.env, caller(), forward(RIVAL, bearer({ aud: RIVAL })));
    expect(res.status).toBe(404);
    expect(w.dispatched).toHaveLength(0);
  });

  it('refuses a token for another resource than the one named, and dispatches nothing', async () => {
    const w = world();
    const res = await handleMcpLine(w.env, caller(), forward(CRM, bearer({ aud: HUB })));
    expect(res.status).toBe(403);
    expect(w.dispatched).toHaveLength(0);
  });
});
