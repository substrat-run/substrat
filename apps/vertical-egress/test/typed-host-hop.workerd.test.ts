import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { TEST_ROUTER_KEY } from './router-key.js';

/**
 * #4846, on workerd: the address a connection's customer typed in is reached by that connection's call
 * and by nothing else, through the production router and egress worker, also while another connection's
 * call of the same app is open in the same isolate.
 *
 * What it cannot hold: that the dispatch namespace gives each dispatch of one script its own outbound
 * parameters. Miniflare runs no dispatched script, so the loader stands in for it here.
 */
const TENANT = '01JZ0000000000000000TENANT';
const SCOPE = '01JZ0000000000000000SC0PE0';
const A = 'https://storage-a.example.com/key';
const B = 'https://storage-b.example.com/key';
const DECLARED = 'https://api.declared.example/key';

let mf: Miniflare;
let sent: string[] = [];
/** Holds each first request to a typed address until `expected` of them are open at once. */
let gate: { expected: number; open: number; release: () => void; all: Promise<void> };
const gateFor = (expected: number) => {
  let release = () => {};
  const all = new Promise<void>((resolve) => (release = resolve));
  gate = { expected, open: 0, release, all };
};

async function web(request: Request): Promise<Response> {
  sent.push(request.url);
  if (request.url === `${A}?away`) return new Response(null, { status: 307, headers: { location: B } });
  if (request.url === `${A}?plain`) return new Response(null, { status: 307, headers: { location: A.replace('https:', 'http:') } });
  if (++gate.open >= gate.expected) gate.release();
  await gate.all;
  return new Response('stored');
}

beforeAll(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./typed-host-hop-entry.ts', import.meta.url).href)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'import'],
    mainFields: ['module', 'main'],
    external: ['cloudflare:workers', 'node:*'],
    write: false,
  });
  mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'worker.mjs', contents: out.outputFiles[0]!.text }],
    compatibilityDate: '2026-07-01',
    workerLoaders: { LOADER: {} },
    bindings: { WIRE_ROUTER_KEY: TEST_ROUTER_KEY, PLATFORM_BASE_DOMAINS: 'substrat.run', PLATFORM_CP_URL: 'https://console.substrat.net', SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net' },
    serviceBindings: { ROUTER: web },
    outboundService: web,
  });
  await mf.ready;
});
afterAll(async () => {
  await mf?.dispose();
});
beforeEach(() => {
  sent = [];
  gateFor(1);
});

/** One bind call for a connection whose customer typed `address` (null: none), making the requests `tries` lists. */
async function call(address: string | null, tries: string[]): Promise<Record<string, string>> {
  const connection = {
    id: '01JZ00000000000000C0NNECT0',
    tenantId: TENANT,
    vertical: 'acme-crm',
    provider: 'acme.storage',
    externalAccountRef: null,
    expiresAt: null,
    secret: { tries: JSON.stringify(tries), ...(address ? { endpoint: address } : {}) },
  };
  const target = {
    deploymentRef: 'acme-crm--v1', slug: 'acme-crm', tenantId: TENANT, scopeId: SCOPE, hosts: ['api.declared.example'],
    ...(address ? { connectionHost: new URL(address).hostname } : {}),
  };
  const res = await mf.dispatchFetch('http://router/', {
    method: 'POST',
    body: JSON.stringify({ target, call: { role: 'bind', provider: 'acme.storage', connection, scopeId: SCOPE, options: {} } }),
  });
  const { status, body } = (await res.json()) as { status: number; body: Record<string, string> };
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}

it('keeps two calls that are open at once, and one with no typed address beside them, to their own hosts', async () => {
  gateFor(3);
  const [a, b, none] = await Promise.all([call(A, [A, B, DECLARED]), call(B, [B, A, DECLARED]), call(null, [DECLARED, A, B])]);
  const refused = '403 by the platform';
  expect(a).toEqual({ [A]: '200', [B]: refused, [DECLARED]: '200' });
  expect(b).toEqual({ [B]: '200', [A]: refused, [DECLARED]: '200' });
  expect(none).toEqual({ [DECLARED]: '200', [A]: refused, [B]: refused });
  expect(sent.filter((url) => url !== DECLARED).sort()).toEqual([A, B]);
});

it('refuses a redirect from the typed address to another host, and to itself over http', async () => {
  expect(await call(A, [`${A}?away`, `${A}?plain`])).toEqual({ [`${A}?away`]: '403 by the platform', [`${A}?plain`]: '403 by the platform' });
  expect(sent).toEqual([`${A}?away`, `${A}?plain`]);
});
