import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';

/**
 * D-91 on workerd: an app's call through its egress gate binding, the gate being the egress worker's
 * own `EgressGate` and the fence the same worker. The gate judges by the props an upload set; what it
 * admits the fence judges again and sends; nothing it refuses leaves, and the tenant a call claims
 * never does.
 */
let mf: Miniflare;
let sent: Request[] = [];

async function web(request: Request): Promise<Response> {
  sent.push(request);
  return new Response('out there');
}

beforeAll(async () => {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('./gate-hop-entry.ts', import.meta.url).href)],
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
    bindings: {
      PLATFORM_BASE_DOMAINS: 'substrat.run',
      PLATFORM_CP_URL: 'https://console.substrat.net',
      SUBSTRAT_PLATFORM_DOMAINS: 'substrat.run,substrat.net',
      CREDENTIAL_INJECTION: 'on',
    },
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
});

const PROPS = { app: 'acme', version: '01VERSION', hosts: ['api.declared.example'] };

async function through(props: unknown, tries: { url: string; method?: string; headers?: Record<string, string> }[]) {
  const res = await mf.dispatchFetch('http://host/', { method: 'POST', body: JSON.stringify({ props, tries }) });
  return (await res.json()) as { status: number; platform: string | null; code: string | null }[];
}

it('sends a read to a declared host, and the tenant it claims does not leave', async () => {
  const out = await through(PROPS, [{ url: 'https://api.declared.example/v1', headers: { 'x-substrat-egress-tenant': 't-claimed' } }]);

  expect(out).toEqual([{ status: 200, platform: null, code: null }]);
  expect(sent.map((r) => r.url)).toEqual(['https://api.declared.example/v1']);
  expect(sent[0]!.headers.get('x-substrat-egress-tenant')).toBeNull();
});

it('refuses at the gate or the fence, and sends nothing: an undeclared host, the platform, a write, a credential, no props', async () => {
  const ref = credentialRefHeader({ provider: 'acme.crm', field: 'apiKey' });
  const refused = await through(PROPS, [
    { url: 'https://elsewhere.example/' },
    { url: 'https://console.substrat.net/internal' },
    { url: 'https://api.declared.example/v1', method: 'POST' },
    { url: 'https://api.declared.example/v1', headers: { [CREDENTIAL_REF_HEADER]: ref } },
  ]);
  const unnamed = await through(undefined, [{ url: 'https://api.declared.example/v1' }]);

  expect(refused.map((r) => [r.status, r.code])).toEqual([
    [403, 'undeclared'],
    [403, 'platform-denied'],
    [403, 'forbidden'],
    [403, 'forbidden'],
  ]);
  expect(unnamed.map((r) => [r.status, r.code])).toEqual([[403, 'no-caller']]);
  expect(sent).toEqual([]);
});
