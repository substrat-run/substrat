import { WorkerEntrypoint } from 'cloudflare:workers';
import { EgressGateEntrypoint } from '@substrat-run/adapter-cloudflare/egress-gate';
import { FacetEgressEntrypoint } from '@substrat-run/adapter-cloudflare';
import type { PlatformHostBuild } from '@substrat-run/contracts';
import { gateAndFence } from '../src/egress-gate-entry.js';
import type { Env as EgressEnv } from '../src/worker.js';

/**
 * The chain gate-attest.workerd.test.ts drives (D-91, broker RFC §6.4): an app's code in a facet loaded
 * by the platform, whose only network is the platform's exit (adapter-cloudflare's `FacetEgressEntrypoint`,
 * exported under the name a supervisor reads), which hands each call to this worker's gate and fence with
 * the props an upload wrote. This main module plays the supervisor: it pins the facet's tenant and scope
 * in the exit's props, as a supervisor named for that scope does.
 *
 * What stands in for the deployment: the host builds the fence trusts (`BUILDS`, contracts' own table in
 * a deployment) and the directory the router asks (`DIRECTORY`, `ControlPlaneDO.gatedCaller` there), both
 * set by the test between calls, as a revocation would change the table of a running fence.
 */

interface Scope {
  tenant: string;
  app: string;
  status: 'active' | 'suspended';
  primary: boolean;
  /** The tenant's egress policy as the directory answers it; absent, the answer carries none, as a router from before it. */
  policy?: unknown;
}

let BUILDS: readonly PlatformHostBuild[] = [];
let DIRECTORY: Record<string, Scope> = {};
/** The props the upload wrote on the gate binding, for the script under test. */
let UPLOAD: unknown = undefined;
const resolved: unknown[] = [];
const verdicts: string[] = [];
/** How many times a call asked the directory. */
let asks = 0;
let directoryDown = false;

const directory: EgressEnv['PEER_CALLS'] = {
  // Never reached: a gated call asks the directory only who calls.
  invoke: async () => { throw new Error('the gate made a peer call'); },
  gatedCaller: async ({ tenantId, scopeId, app }: { tenantId: string; scopeId: string; app: string }) => {
    asks++;
    if (directoryDown) throw new Error('directory unreachable');
    const s = DIRECTORY[scopeId];
    if (!s || s.tenant !== tenantId || s.app !== app) return { state: 'unknown', primary: false };
    if (s.status !== 'active') return { state: 'inactive', primary: false };
    return { state: 'ok', primary: s.primary, ...(s.policy !== undefined ? { egressPolicy: s.policy } : {}) };
  },
};

const credentials = {
  resolve: async (caller: unknown) => {
    resolved.push(caller);
    return { ok: true, value: 'sk_attested', binding: { hosts: ['api.declared.example'], methods: ['GET'], paths: ['/v1'] }, scheme: { as: 'bearer' } };
  },
};

/** The worker's gate, forwarding to its fence with the stand-ins above. */
export class EgressGate extends EgressGateEntrypoint {
  override fetch(request: Request): Promise<Response> {
    const props = this.ctx.props;
    const env: EgressEnv = {
      ...(this.env as EgressEnv),
      PEER_CALLS: directory,
      CREDENTIALS: credentials as never,
      ANALYTICS: { writeDataPoint: (p: { blobs?: string[] }) => void verdicts.push(p.blobs?.[1] ?? '') } as unknown as AnalyticsEngineDataset,
    };
    return gateAndFence(request, props, env, this.ctx, { builds: BUILDS });
  }
}

/** The platform's exit, its gate binding the one an upload gives the script: this worker's gate with the upload's props. */
export class SubstratFacetEgress extends FacetEgressEntrypoint {
  constructor(ctx: ExecutionContext, env: object) {
    const exports = (ctx as unknown as { exports: { EgressGate(options: { props: unknown }): Fetcher } }).exports;
    super(ctx, { ...env, SUBSTRAT_EGRESS_GATE: exports.EgressGate({ props: UPLOAD }) } as never);
  }
}

/** The app: makes each call it is asked for, by its own `fetch` or straight at a gate binding it holds. */
const APP = `export default {
  async fetch(request, env) {
    const tries = await request.json();
    const out = [];
    for (const t of tries) {
      const init = { method: t.method ?? 'GET', headers: t.headers ?? {} };
      const res = t.binding ? await env.SUBSTRAT_EGRESS_GATE.fetch(t.url, init) : await fetch(t.url, init);
      out.push({ status: res.status, platform: res.headers.get('x-substrat-egress'), ...(res.status === 403 && !res.headers.get('x-substrat-egress') ? { code: (await res.json()).code } : {}) });
    }
    return Response.json(out);
  },
};`;

interface Run {
  builds?: PlatformHostBuild[];
  directory?: Record<string, Scope>;
  directoryDown?: boolean;
  upload: unknown;
  /** The app's module, in place of `APP`: it is handed `tries` as that one is. */
  app?: string;
  /** The tenant and scope the platform pins for the facet. */
  pin: { tenant: string; scope: string };
  /** An app that is not isolated holds the gate binding itself, as app code in a script does today. */
  holdsGate?: boolean;
  tries: { url: string; method?: string; headers?: Record<string, string>; binding?: boolean }[];
}

let loads = 0;

export default class Host extends WorkerEntrypoint<EgressEnv & { LOADER: WorkerLoader }> {
  override async fetch(request: Request): Promise<Response> {
    const run = (await request.json()) as Run;
    if (run.builds) BUILDS = run.builds;
    if (run.directory) DIRECTORY = run.directory;
    directoryDown = run.directoryDown === true;
    asks = 0;
    UPLOAD = run.upload;
    resolved.length = 0;
    verdicts.length = 0;
    const exports = (this.ctx as unknown as {
      exports: { SubstratFacetEgress(o: { props: unknown }): Fetcher; EgressGate(o: { props: unknown }): Fetcher };
    }).exports;
    const exit = exports.SubstratFacetEgress({ props: { tenant: run.pin.tenant, scope: run.pin.scope } });
    // A fresh isolate per run, so each holds the exit and the binding this run's props name.
    const app = this.env.LOADER.load({
      compatibilityDate: '2026-07-01',
      mainModule: 'app.js',
      modules: { 'app.js': run.app ?? APP },
      env: run.holdsGate ? { SUBSTRAT_EGRESS_GATE: exports.EgressGate({ props: UPLOAD }) } : {},
      globalOutbound: exit,
    } as never).getEntrypoint();
    loads++;
    const res = await app.fetch(new Request(`http://app/${loads}`, { method: 'POST', body: JSON.stringify(run.tries) }));
    return Response.json({ calls: await res.json(), resolved: [...resolved], verdicts: [...verdicts], asks });
  }
}
