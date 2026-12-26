import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RELAY_CALLER_HEADER } from '@substrat-run/contracts';

/**
 * A call the app's routes make through the door handle reaches the control plane's relay with the caller
 * PROVEN (scope-facets.md §9): a routes facet has no network, but the handle is the script's own
 * entrypoint, so what it fetches leaves by the script's outbound, the egress worker, which writes the
 * caller from the dispatch parameters (`OUTBOUND_POLICY`) and hands the call to the relay's gateway.
 *
 * The script, its Worker Loader facet, the handle (a loopback entrypoint whose props pin the tenant) and
 * the egress worker's `OUTBOUND_POLICY` are set up as an upload sets them; the egress worker and the
 * relay's caller check are the real ones. What Miniflare cannot show is Cloudflare's own dispatch: that
 * the params of the dispatch a person's request was made through apply to a fetch made inside a
 * loopback entrypoint a facet called. Here that is the outbound service of the script, as a deployment
 * binds it.
 */
const TENANT = '01JZ0000000000000000000T01';
const SCOPE = '01JZ0000000000000000000S01';
const OTHER_TENANT = '01JZ0000000000000000000T02';
const OTHER_SCOPE = '01JZ0000000000000000000S02';
const CP = 'https://console.test';

const SCRIPT = `
import { WorkerEntrypoint } from 'cloudflare:workers';

/** What the platform's handle does for a route: the tenant is its props, the scope the request's. */
export class Handle extends WorkerEntrypoint {
  async bindings(scopeId, asked) {
    const res = await fetch(this.env.CONTROL_PLANE_URL + '/internal/connections/bindings', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(asked?.headers ?? {}) },
      body: JSON.stringify({ tenantId: this.ctx.props.tenantId, scopeId }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}

const FACET = \`export default {
  async fetch(request, env) {
    const ask = await request.json();
    const out = {};
    out.handle = await env.HANDLE.bindings(ask.scopeId, ask.asked);
    try { await fetch('https://elsewhere.test/'); out.own = 'reached'; } catch (e) { out.own = 'refused'; }
    return Response.json(out);
  },
};\`;

export default {
  async fetch(request, env, ctx) {
    const node = JSON.parse(request.headers.get('x-node'));
    const facet = env.LOADER.get('routes:' + node.tenantId, () => ({
      compatibilityDate: '2026-07-01',
      mainModule: 'routes.js',
      modules: { 'routes.js': FACET },
      env: { HANDLE: ctx.exports.Handle({ props: { tenantId: node.tenantId } }) },
      globalOutbound: null,
    }));
    return facet.getEntrypoint().fetch(new Request('http://routes/', { method: 'POST', body: await request.text() }));
  },
};
`;

let mf: Miniflare;

beforeAll(async () => {
  const bundle = async (entry: string, platform: 'neutral' = 'neutral') =>
    (
      await build({
        entryPoints: [fileURLToPath(new URL(entry, import.meta.url).href)],
        bundle: true,
        format: 'esm',
        platform,
        conditions: ['workerd', 'worker', 'import'],
        mainFields: ['module', 'main'],
        external: ['cloudflare:workers'],
        write: false,
      })
    ).outputFiles[0]!.text;
  const egress = await bundle('../src/index.ts');
  const gateway = await bundle('./relay-from-handle-entry.ts');
  mf = new Miniflare({
    workers: [
      {
        name: 'script',
        modules: [{ type: 'ESModule', path: 'script.mjs', contents: SCRIPT }],
        compatibilityDate: '2026-07-01',
        workerLoaders: { LOADER: {} },
        bindings: { CONTROL_PLANE_URL: CP },
        outboundService: 'egress',
      },
      {
        name: 'egress',
        modules: [{ type: 'ESModule', path: 'egress.mjs', contents: egress }],
        compatibilityDate: '2026-07-01',
        bindings: {
          PLATFORM_CP_URL: CP,
          PLATFORM_BASE_DOMAINS: 'substrat.run',
          // The dispatch parameters the router sets for the request: never the script's to change.
          OUTBOUND_POLICY: { slug: 'tock', tenant: TENANT, scope: SCOPE, hosts: [] },
        },
        serviceBindings: { RELAY: { name: 'gateway', entrypoint: 'Gateway' } },
      },
      {
        name: 'gateway',
        modules: [{ type: 'ESModule', path: 'gateway.mjs', contents: gateway }],
        compatibilityDate: '2026-07-01',
        bindings: { PLATFORM_SECRET: 'the-shared-credential' },
      },
    ],
  });
  await mf.ready;
}, 60_000);
afterAll(() => mf?.dispose());

const asked = (node: { tenantId: string; scopeId: string }, body: unknown) =>
  mf.dispatchFetch('http://script/', { method: 'POST', headers: { 'x-node': JSON.stringify(node) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));

it("reaches the relay on a person's request with the caller proven, for the asserted tenant and scope, and no credential", async () => {
  const { status, json } = await asked({ tenantId: TENANT, scopeId: SCOPE }, { scopeId: SCOPE });
  expect(status).toBe(200);
  expect(json.handle.status, JSON.stringify(json)).toBe(200);
  expect(json.handle.body).toEqual({
    path: '/internal/connections/bindings',
    named: { tenantId: TENANT, scopeId: SCOPE },
    verdict: { ok: true, proven: true },
    credentialSent: false,
  });
  // The facet itself has no network: only the handle leaves.
  expect(json.own).toBe('refused');
});

it('refuses a scope or a tenant other than the one the dispatch was made for, and takes no caller the script writes', async () => {
  const otherScope = await asked({ tenantId: TENANT, scopeId: SCOPE }, { scopeId: OTHER_SCOPE });
  expect(otherScope.json.handle.status).toBe(200);
  expect(otherScope.json.handle.body.verdict).toMatchObject({ ok: false });
  const otherTenant = await asked({ tenantId: OTHER_TENANT, scopeId: SCOPE }, { scopeId: SCOPE });
  expect(otherTenant.json.handle.body.verdict).toMatchObject({ ok: false });
  // A caller header the script puts on its own request is dropped at the egress worker and replaced.
  const forged = await asked(
    { tenantId: TENANT, scopeId: SCOPE },
    { scopeId: SCOPE, asked: { headers: { [RELAY_CALLER_HEADER]: JSON.stringify({ vertical: 'tock', tenantId: OTHER_TENANT, scopeId: OTHER_SCOPE }) } } },
  );
  expect(forged.json.handle.body.verdict).toEqual({ ok: true, proven: true });
});

it("admits an active sibling scope of the same tenant and app for a proven caller, by the relay's existing policy, and no other", async () => {
  const sibling = await asked({ tenantId: TENANT, scopeId: SCOPE }, { scopeId: '01JZ0000000000000000000S03' });
  expect(sibling.json.handle.body.verdict).toEqual({ ok: true, proven: true });
  // Another app's scope, a scope of this app that is not active, and one the directory does not know are refused.
  for (const scopeId of ['01JZ0000000000000000000S04', '01JZ0000000000000000000S05', OTHER_SCOPE]) {
    const out = await asked({ tenantId: TENANT, scopeId: SCOPE }, { scopeId });
    expect(out.json.handle.body.verdict, scopeId).toMatchObject({ ok: false });
  }
});
