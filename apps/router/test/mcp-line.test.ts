import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import {
  decodeWireEnvelope,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_SIGNATURE_HEADER,
  WIRE_STATE_VAR,
  wirePersonActor,
  wireVerifiedCallerOf,
  type WireVerificationLine,
} from '@substrat-run/contracts/wire-signing';
import { readRoutedNode } from '@substrat-run/vertical-host';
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

  it.each([
    ['any letter case', 'bEARER '],
    ['several spaces', 'Bearer   '],
  ])('reads the bearer scheme as the target does: %s', async (_how, scheme) => {
    const authorization = bearer({ aud: CRM }).replace(/^Bearer /, scheme);
    expect(await decideMcpLine(caller(), { resource: CRM, authorization }, resolve)).toMatchObject({ outcome: 'deliver' });
  });

  it('delivers a same-tenant call to the resource’s hostname, one hop deeper', async () => {
    const decision = await decideMcpLine(caller({ depth: 1 }), { resource: CRM, authorization: bearer({ aud: [CRM], act: { sub: 'hub' } }) }, resolve);
    expect(decision).toMatchObject({ outcome: 'deliver', hostname: 'crm.acme.example', resource: CRM, depth: 2, target: { scopeId: CRM_SCOPE } });
  });
});

/** The deployments' signing pair: the router signs with the private half, each entry holds the public. */
let pair: { privateKey: string; publicKey: string };

type Gate = <E>(
  worker: { fetch(request: Request, env: E, ctx: unknown): unknown },
  options: {
    routedNode: (headers: Headers, env: E) => { tenantId: string; scopeId: string; surface: string; verticalSlug: string | null } | null;
    routerSecret: (env: E) => string | undefined;
    platformSecret: (env: E) => string | undefined;
    log?: (line: string) => void;
  },
) => { fetch?(request: Request, env: E, ctx: unknown): unknown };
let withWireGate: Gate;

afterEach(() => vi.restoreAllMocks());

beforeAll(async () => {
  pair = await generateScopeStoreKeyPair();
  const gatePath = fileURLToPath(new URL('../../../packages/control-plane-api/platform-entry/wire-gate.ts', import.meta.url).href);
  ({ withWireGate } = (await import(/* @vite-ignore */ gatePath)) as { withWireGate: Gate });
});

/** The router's v2 signer, which the line requires. */
const V2 = { WIRE_SIGN: 'on', WIRE_ROUTER_KEY: '', WIRE_SIGN_VERSION: '2' };

/**
 * A directory over `ROUTES`, counting reads, and a namespace whose every deployment sits behind the
 * platform entry's real verifier in `signed-only`, so only a valid envelope admits a request. Its
 * vertical reads the routed node the way every vertical does, against the deployment's own value.
 */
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
  const sent: Request[] = [];
  const handed: { request: Request; node: unknown; body: string }[] = [];
  const lines: WireVerificationLine[] = [];
  const DISPATCH = {
    get: (name: string, _args: unknown, opts: { outbound: { OUTBOUND_POLICY: Record<string, unknown> } }) => {
      const deployment = {
        ROUTER_SECRET: 'deployment-held-value',
        [WIRE_ROUTER_KEYS_VAR]: pair.publicKey,
        [WIRE_AUDIENCE_VAR]: name,
        [WIRE_STATE_VAR]: 'signed-only',
      };
      const gate = withWireGate<typeof deployment>(
        {
          fetch: async (request: Request, e: typeof deployment) => {
            const node = readRoutedNode(request.headers, { expectedSecret: e.ROUTER_SECRET });
            handed.push({ request, node, body: await request.text() });
            return new Response('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}', { headers: { 'content-type': 'application/json' } });
          },
        },
        {
          routedNode: (headers, e) => readRoutedNode(headers, { expectedSecret: e.ROUTER_SECRET }),
          routerSecret: (e) => e.ROUTER_SECRET,
          platformSecret: () => undefined,
          log: (line) => lines.push(JSON.parse(line) as WireVerificationLine),
        },
      );
      return {
        fetch: (request: Request) => {
          sent.push(request);
          return gate.fetch!(request, deployment, {}) as Promise<Response>;
        },
      };
    },
  };
  const policies: Record<string, unknown>[] = [];
  const recordingDispatch = {
    get: (name: string, args: unknown, opts: { outbound: { OUTBOUND_POLICY: Record<string, unknown> } }) => {
      policies.push(opts.outbound.OUTBOUND_POLICY);
      return DISPATCH.get(name, args, opts);
    },
  };
  const env = {
    ROUTER_SECRET: 'router-held-value',
    MCP_LINE: 'on',
    ...V2,
    WIRE_ROUTER_KEY: pair.privateKey,
    CONTROL_PLANE,
    DISPATCH: recordingDispatch,
  } as unknown as Env;
  return { env, sent, handed, lines, policies, reads: () => reads };
}

const forward = (resource: string, authorization: string, extra: Record<string, string> = {}) =>
  new Request('https://mcp.substrat.internal/deliver', {
    method: 'POST',
    headers: { authorization, [MCP_LINE_RESOURCE_HEADER]: resource, 'content-type': 'application/json', ...extra },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });

describe('handleMcpLine (#3360)', () => {
  it.each([
    ['the line is not switched on', { MCP_LINE: undefined }],
    ['the router does not sign version 2', { WIRE_SIGN_VERSION: undefined }],
    ['the router does not sign at all', { WIRE_SIGN: undefined }],
  ])('is closed when %s: nothing is resolved or dispatched', async (_why, over) => {
    const w = world();
    const res = await handleMcpLine({ ...w.env, ...over } as Env, caller(), forward(CRM, bearer({ aud: CRM })));
    expect(res.status).toBe(503);
    expect(w.reads()).toBe(0);
    expect(w.sent).toHaveLength(0);
  });

  it('delivers on the version 2 envelope alone: no shared credential leaves the router, and the target’s entry admits it', async () => {
    const w = world();
    const token = bearer({ aud: CRM });
    const res = await handleMcpLine(
      w.env,
      caller({ depth: 1 }),
      forward(CRM, token, { 'mcp-protocol-version': '2025-06-18', cookie: 'sb_session=hub', 'x-substrat-tenant': OTHER_TENANT }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    // What left the router: signed as a version 2 route for the target's deployment and scope, and
    // carrying no shared credential at all.
    const out = w.sent[0]!;
    expect([...out.headers.keys()].filter((h) => h.startsWith('x-substrat-')).sort()).toEqual([WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER].sort());
    expect(decodeWireEnvelope(out.headers.get(WIRE_ENVELOPE_HEADER) ?? '')?.claims).toMatchObject({
      v: 2,
      iss: 'router',
      kind: 'route',
      aud: 'crm-01',
      tenantId: TENANT,
      scopeId: CRM_SCOPE,
    });
    expect(w.policies[0]).toMatchObject({ tenant: TENANT, scope: CRM_SCOPE, depth: 2, primary: true });
    // What the target was handed: admitted on the envelope alone, as the router resolved it.
    expect(w.lines[0]).toMatchObject({ outcome: 'signed-accepted', legacy: 'absent', envelope: 2 });
    const { request, node, body } = w.handed[0]!;
    expect(node).toMatchObject({ tenantId: TENANT, scopeId: CRM_SCOPE });
    expect(request.method).toBe('POST');
    expect(request.url).toBe(CRM);
    expect(body).toBe('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    expect(request.headers.get('authorization')).toBe(token);
    expect(request.headers.get('mcp-protocol-version')).toBe('2025-06-18');
    expect(request.headers.get('cookie')).toBeNull();
    expect(request.headers.get(MCP_LINE_RESOURCE_HEADER)).toBeNull();
  });

  it('names the master app, its scope and the person on the delivery only behind its switch (K-66 amended, #4149)', async () => {
    const token = bearer({ aud: CRM });
    // On: the envelope carries the caller lines, the target's entry verifies them against the
    // amended row and records them on the request it hands the vertical.
    const on = world();
    expect((await handleMcpLine({ ...on.env, MCP_LINE_CALLER: 'on' } as Env, caller(), forward(CRM, token))).status).toBe(200);
    expect(on.lines[0]).toMatchObject({ outcome: 'signed-accepted', envelope: 2 });
    expect(decodeWireEnvelope(on.sent[0]!.headers.get(WIRE_ENVELOPE_HEADER) ?? '')?.claims).toMatchObject({
      kind: 'route',
      callerApp: 'acme/hub',
      callerScope: HUB_SCOPE,
    });
    expect(wireVerifiedCallerOf(on.handed[0]!.request)).toEqual({
      iss: 'router',
      callerApp: 'acme/hub',
      callerScope: HUB_SCOPE,
      actor: await wirePersonActor(token.replace(/^Bearer /, '')),
    });
    // Off (the default): a caller-free route, exactly as an older entry admits it.
    const off = world();
    expect((await handleMcpLine(off.env, caller(), forward(CRM, token))).status).toBe(200);
    expect(decodeWireEnvelope(off.sent[0]!.headers.get(WIRE_ENVELOPE_HEADER) ?? '')?.claims).toMatchObject({ callerApp: null, actor: null });
    expect(wireVerifiedCallerOf(off.handed[0]!.request)).toBeNull();
  });

  it('a delivery the router cannot sign is refused, never sent on the legacy credential', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => void logged.push(line));
    const requestLine = () => JSON.parse(logged.find((l) => l.includes('"router":"request"'))!) as Record<string, unknown>;
    const w = world();
    const res = await handleMcpLine({ ...w.env, WIRE_ROUTER_KEY: 'not-a-key' } as Env, caller(), forward(CRM, bearer({ aud: CRM })));
    expect(res.status).toBe(503);
    expect(w.sent).toHaveLength(0);
    // K-58, #3373: no deployment was handed it, so its line names none, and the readiness report does
    // not count it as traffic the target's entry should have judged.
    expect(requestLine()).toMatchObject({ status: 503 });
    expect(requestLine()).not.toHaveProperty('deploymentRef');
    // Its twin: the same delivery signed is handed to the deployment, and its line names it.
    logged.length = 0;
    expect((await handleMcpLine(world().env, caller(), forward(CRM, bearer({ aud: CRM })))).status).toBe(200);
    expect(requestLine()).toMatchObject({ deploymentRef: 'crm-01', status: 200 });
  });

  it('refuses another tenant’s app and dispatches nothing', async () => {
    const w = world();
    const res = await handleMcpLine(w.env, caller(), forward(RIVAL, bearer({ aud: RIVAL })));
    expect(res.status).toBe(404);
    expect(w.sent).toHaveLength(0);
  });

  it('refuses a token for another resource than the one named, and dispatches nothing', async () => {
    const w = world();
    const res = await handleMcpLine(w.env, caller(), forward(CRM, bearer({ aud: HUB })));
    expect(res.status).toBe(403);
    expect(w.sent).toHaveLength(0);
  });
});
