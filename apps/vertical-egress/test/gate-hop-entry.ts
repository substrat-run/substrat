import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env as EgressEnv } from '../src/worker.js';

/**
 * The egress worker's own `EgressGate` for gate-hop.workerd.test.ts (D-91), exported from this main
 * module as the deployed worker exports it (`src/index.ts`). Miniflare runs no dispatched script, so
 * the Worker Loader stands in for an uploaded app, bound `SUBSTRAT_EGRESS_GATE` to the gate with the
 * props an upload writes, which is the binding the uploader gives a pushed script.
 */
export { EgressGate } from '../src/egress-gate-entry.js';

interface HopEnv extends EgressEnv {
  LOADER: WorkerLoader;
}

/** The app: makes each request it is asked for through its gate binding and reports what came back. */
const APP = `export default {
  async fetch(request, env) {
    const tries = await request.json();
    const out = [];
    for (const t of tries) {
      const res = await env.SUBSTRAT_EGRESS_GATE.fetch(t.url, { method: t.method, headers: t.headers ?? {} });
      const body = await res.text();
      out.push({ status: res.status, platform: res.headers.get('x-substrat-egress'), code: res.status === 403 ? JSON.parse(body).code : null });
    }
    return Response.json(out);
  },
};`;

export default class Host extends WorkerEntrypoint<HopEnv> {
  override async fetch(request: Request): Promise<Response> {
    const { props, tries } = (await request.json()) as { props: unknown; tries: unknown };
    const exports = (this.ctx as unknown as { exports: { EgressGate(options: { props: unknown }): Fetcher } }).exports;
    const app = this.env.LOADER.load({
      compatibilityDate: '2026-07-01',
      mainModule: 'app.js',
      modules: { 'app.js': APP },
      env: { SUBSTRAT_EGRESS_GATE: exports.EgressGate({ props }) },
      globalOutbound: null,
    }).getEntrypoint();
    return app.fetch(new Request('http://app/', { method: 'POST', body: JSON.stringify(tries) }));
  }
}
