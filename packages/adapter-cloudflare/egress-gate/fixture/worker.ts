/**
 * The fixture script for the egress gate (#3476). It exports the gate (`EgressGate`) as an app's
 * script would, and stands in for the loader: `POST /run` loads a facet with no env and its
 * `globalOutbound` pointed at the gate, the caller in the gate's props, and has the facet make one
 * call. The answer carries what the facet got back, what reached `forward`, and the gate's log lines.
 *
 * `forward` records the request instead of sending it: nothing here reaches a network.
 *
 * With `packaged: true` (#3476 M3) the gate is instead the module the platform packages
 * (`PACKAGED_EGRESS_GATE`, control-plane-api's `PLATFORM_EGRESS_GATE_SOURCE`), loaded as its own
 * worker beside a test-only module that defines it. workerd hands no dynamically loaded worker's
 * entrypoint to another, so the facet's `globalOutbound` is `PackagedGate`, which loads that worker
 * and forwards each call to its gate with the caller's props as given: the packaged bytes judge.
 * The packaged gate is defined with no deny list, so it is fed the platform's from the domains its
 * worker's env names (`SUBSTRAT_PLATFORM_DOMAINS`, `domains` in the run), or refuses with none.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { CREDENTIAL_REF_HEADER } from '@substrat-run/contracts';
import type { EgressTenantPolicy } from '@substrat-run/contracts/egress-gate';
import { defineEgressGate, type EgressGateLine, type EgressGateProps } from '../../src/egress-gate.js';

interface Env {
  LOADER: WorkerLoader;
  PACKAGED_EGRESS_GATE: string;
}

interface Forwarded {
  method: string;
  url: string;
  credentialRef: string | null;
  body: string;
}

const forwarded: Forwarded[] = [];
const lines: EgressGateLine[] = [];
/** Whether the gate had read the request's body by the time it answered, per call. */
const bodyUsed: boolean[] = [];

const Gate = defineEgressGate({
  // The fixture's own list. The gate has none of its own.
  platformDeny: ['metadata.internal'],
  forward: async (request) => {
    forwarded.push({
      method: request.method,
      url: request.url,
      credentialRef: request.headers.get(CREDENTIAL_REF_HEADER),
      body: await request.text(),
    });
    return new Response('from upstream', { status: 200 });
  },
  log: (line) => lines.push(line),
});

export class EgressGate extends Gate {
  override async fetch(request: Request): Promise<Response> {
    const answer = await super.fetch(request);
    bodyUsed.push(request.bodyUsed);
    return answer;
  }
}

/**
 * The same gate with a tenant policy port (§8, the gate's row): `policy` in the run is what the port
 * answers (`'throws'` makes it throw), and `asked` records each key it was asked for.
 */
let policy: unknown;
const asked: unknown[] = [];
const PolicyGateBase = defineEgressGate({
  platformDeny: ['metadata.internal'],
  forward: async (request) => {
    forwarded.push({ method: request.method, url: request.url, credentialRef: request.headers.get(CREDENTIAL_REF_HEADER), body: await request.text() });
    return new Response('from upstream', { status: 200 });
  },
  log: (line) => lines.push(line),
  tenantPolicy: async (key) => {
    asked.push(key);
    if (policy === 'throws') throw new Error('directory unreachable');
    return policy as EgressTenantPolicy | undefined;
  },
});

export class PolicyGate extends PolicyGateBase {
  override async fetch(request: Request): Promise<Response> {
    const answer = await super.fetch(request);
    bodyUsed.push(request.bodyUsed);
    return answer;
  }
}

/** The facet: one call, as the test describes it, through its only network, the gate. */
const FACET_SOURCE = `
export default {
  async fetch(request) {
    const call = await request.json();
    const answer = await fetch(call.url, { method: call.method, headers: call.headers ?? {}, body: call.body ?? undefined });
    return Response.json({ status: answer.status, type: answer.headers.get('content-type'), body: await answer.text() });
  },
};
`;

/**
 * The test-only module beside the packaged gate: it defines the gate from the packaged factory with
 * the fixture's deny list, echoes an admitted call back as the answer, and keeps the log lines for
 * its default entrypoint to read back. Nothing here is platform code.
 */
const packagedGateCode = (env: Env, domains: string | null) => ({
  compatibilityDate: '2026-07-01',
  mainModule: 'main.js',
  modules: { 'gate.js': env.PACKAGED_EGRESS_GATE, 'main.js': PACKAGED_MAIN },
  env: domains === null ? {} : { SUBSTRAT_PLATFORM_DOMAINS: domains },
  globalOutbound: null,
});

/** Carries a facet's call to the packaged gate of one run, the caller's props passed on unchanged. */
export class PackagedGate extends WorkerEntrypoint<Env, { run: string; caller: EgressGateProps | null; domains: string | null }> {
  override async fetch(request: Request): Promise<Response> {
    const { run, caller, domains } = this.ctx.props;
    const gate = this.env.LOADER.get(run, () => packagedGateCode(this.env, domains));
    return gate.getEntrypoint('EgressGate', caller === null ? {} : { props: caller }).fetch(request);
  }
}

const PACKAGED_MAIN = `
import { defineEgressGate } from './gate.js';
const lines = [];
export const EgressGate = defineEgressGate({
  forward: async (request) => Response.json({
    forwarded: { method: request.method, url: request.url, credentialRef: request.headers.get(${JSON.stringify(CREDENTIAL_REF_HEADER)}), body: await request.text() },
  }),
  log: (line) => lines.push(line),
});
export default { fetch: () => Response.json(lines) };
`;

export default class Fixture extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const run = (await request.json()) as {
      props: EgressGateProps | null;
      call: unknown;
      packaged?: boolean;
      domains?: string | null;
      /** Present: the run goes through `PolicyGate`, whose port answers this. */
      policy?: unknown;
    };
    const { props, call, packaged, domains } = run;
    if (packaged) return this.runPackaged(props, call, domains ?? null);
    forwarded.length = 0;
    lines.length = 0;
    bodyUsed.length = 0;
    asked.length = 0;
    const withPolicy = 'policy' in run;
    // JSON has no undefined: `'__unset__'` is a port that answers it (this tenant set no policy).
    policy = run.policy === '__unset__' ? undefined : run.policy;
    type Gates = Record<'EgressGate' | 'PolicyGate', (options: { props?: unknown }) => Fetcher>;
    const exports = (this.ctx as unknown as { exports: Gates }).exports;
    const facet = this.env.LOADER.load({
      compatibilityDate: '2026-07-01',
      mainModule: 'facet.js',
      modules: { 'facet.js': FACET_SOURCE },
      env: {},
      // No caller: the loader passes no props at all (workerd refuses a null one).
      globalOutbound: exports[withPolicy ? 'PolicyGate' : 'EgressGate'](props === null ? {} : { props }),
    });
    const answer = await facet.getEntrypoint().fetch('https://facet.internal/', { method: 'POST', body: JSON.stringify(call) });
    return Response.json({ facet: await answer.json(), forwarded: [...forwarded], lines: [...lines], bodyUsed: [...bodyUsed], asked: [...asked] });
  }

  private async runPackaged(props: EgressGateProps | null, call: unknown, domains: string | null): Promise<Response> {
    const run = `packaged-gate-${crypto.randomUUID()}`;
    const exports = (this.ctx as unknown as { exports: { PackagedGate(options: { props: unknown }): Fetcher } }).exports;
    const facet = this.env.LOADER.load({
      compatibilityDate: '2026-07-01',
      mainModule: 'facet.js',
      modules: { 'facet.js': FACET_SOURCE },
      env: {},
      // The caller as a loader names it: the gate's props, or (no caller) none at all.
      globalOutbound: exports.PackagedGate({ props: { run, caller: props, domains } }),
    });
    const gateWorker = this.env.LOADER.get(run, () => packagedGateCode(this.env, domains));
    const answer = await facet.getEntrypoint().fetch('https://facet.internal/', { method: 'POST', body: JSON.stringify(call) });
    const facetAnswer = await answer.json();
    const gateLines = await (await gateWorker.getEntrypoint().fetch('https://gate.internal/lines')).json();
    return Response.json({ facet: facetAnswer, lines: gateLines });
  }
}
