/**
 * D-85 (#3752): the pass box the uploader supplies to a pushed vertical that places a job in a
 * container, bound as `SUBSTRAT_PASSES` (`withPlatformEntry`), the way it supplies the sweeper and the
 * delivery broker.
 *
 * Three things, and no kernel of its own:
 *
 * - **The launcher.** Published at module evaluation under `substrat.container-passes`, where the
 *   vertical's own scope host looks for one (`registeredContainerPasses`). Its placements are the
 *   ones `substrat push` wrote into the bundle's `substrat-passes.js`, which the entry imports and
 *   which publishes them under `substrat.container-pass-jobs`.
 * - **The box**, one Durable Object per run. It starts the run's container with no internet, the
 *   job's runtime image and instance type, and one intercepted hostname, `run.substrat.internal`,
 *   which reaches the door below. An alarm at the pass's deadline fails the pass through the door and
 *   stops the container; a pass that ends stops it shortly after.
 * - **The door.** Every request the container makes to `run.substrat.internal` is handed to the
 *   vertical's own scope host (`serveContainerPass`, through the host the vertical's
 *   `mountPlatformSurface` registered under `substrat.scope-due-host`), so the door runs the kernel
 *   the vertical shipped. The run's identity and lease travel in the door's props, which only this
 *   script can set, so the container holds no credential.
 *
 * - **The public read** (D-86). Every other request the container makes, HTTP or HTTPS, is
 *   intercepted and judged by contracts' `publicReadRefusal`: a job that declares `publicRead` may
 *   `GET` and `HEAD` public addresses, with credentials stripped, the body capped at its declared
 *   maximum and each read written as an `egress` line with its host and bytes. A job that declares
 *   none reaches nothing but its door. The container has no other route out.
 *
 * The outcome never comes from the container's exit: `monitor()` resolves some twenty seconds late
 * (the spike, `spikes/container-passes`). It comes through the door, as the pass commits or fails.
 *
 * Bundled on its own by `tools/platform-entry-emit.mts` into the module the entry re-exports, so it
 * imports nothing but `cloudflare:workers` and contracts' dependency-free public-read rule, and the keys and names it shares with contracts and the
 * kernel are spelled out; control-plane-api's `platform-entry.test.ts` holds them equal.
 */
import { DurableObject, WorkerEntrypoint, env as scriptEnv } from 'cloudflare:workers';
import {
  PUBLIC_READ_DROPPED_REQUEST_HEADERS,
  PUBLIC_READ_DROPPED_RESPONSE_HEADERS,
  PUBLIC_READ_TIMEOUT_MS,
  publicReadRefusal,
} from '@substrat-run/contracts/public-read';

const CONTAINER_PASSES_KEY = 'substrat.container-passes';
const PASS_JOBS_KEY = 'substrat.container-pass-jobs';
const SCOPE_DUE_HOST_KEY = 'substrat.scope-due-host';
const BINDING = 'SUBSTRAT_PASSES';
const DOOR_ENTRYPOINT = 'SubstratPassDoor';
const EGRESS_ENTRYPOINT = 'SubstratPassEgress';
/** Where the platform's base domains reach the box: a plain-text binding the uploader writes. */
const PLATFORM_DOMAINS_VAR = 'SUBSTRAT_PLATFORM_DOMAINS';
/** The certificate the HTTPS intercept signs with, which the container's Node must trust. */
const INTERCEPT_CA = '/etc/cloudflare/certs/cloudflare-containers-ca.crt';
const DOOR_HOST = 'run.substrat.internal';
/** The managed image `node24` runs on: Node 24, and no registry image to pull. */
const MANAGED_NODE24 = 'cloudflare/debian-trixie';
/** How long a box waits after its pass ended before it stops the container, so the last reply lands. */
const ENDED_GRACE_MS = 15_000;

/**
 * What the container runs: fetch the pass's bundle from the door, import it, and call its default
 * export (`containerPass(handler)`) with the door. The pass itself commits or fails through the door;
 * this only covers a bundle that never started.
 */
const BOOT = `
const door = 'http://${DOOR_HOST}';
(async () => {
  const res = await fetch(door + '/bundle');
  if (!res.ok) throw new Error('the door served no bundle (' + res.status + ')');
  const fs = await import('node:fs');
  fs.writeFileSync('/tmp/substrat-pass.mjs', await res.text());
  const pass = await import('/tmp/substrat-pass.mjs');
  await pass.default({ door, fetch: globalThis.fetch.bind(globalThis) });
  process.exit(0);
})().catch(async (err) => {
  console.error(err);
  try {
    await fetch(door + '/fail', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: 'the pass did not start: ' + String((err && err.message) || err) }) });
  } catch {}
  process.exit(1);
});
`;

interface Placement {
  readonly runtime: string;
  readonly instance: string;
  readonly passDeadlineMs: number;
  readonly publicRead?: { readonly maxBytes: number };
}
interface Ticket {
  readonly runId: string;
  readonly moduleId: string;
  readonly job: string;
  readonly instance: string;
}
interface Launch {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly ticket: Ticket;
  readonly placement: Placement;
}
type PassJobs = Readonly<Record<string, { readonly placement: Placement; readonly source: string }>>;
interface PassHost {
  serveContainerPass(
    tenantId: string,
    scopeId: string,
    ticket: Ticket,
    request: Request,
    options?: { bundle?: () => Promise<string>; ended?: () => Promise<void> },
  ): Promise<Response>;
}
/** The part of `ctx.container` the box uses; the spike measured each call. */
interface PassContainer {
  readonly running: boolean;
  readonly images?: Readonly<Record<string, string>>;
  start(options: {
    image: string;
    instance: string;
    enableInternet: boolean;
    entrypoint: string[];
    env: Record<string, string>;
    labels: Record<string, string>;
  }): void;
  destroy(reason?: string): Promise<void>;
  interceptOutboundHttp(host: string, target: unknown): Promise<void>;
  interceptOutboundHttps(host: string, target: unknown): Promise<void>;
  interceptAllOutboundHttp(target: unknown): Promise<void>;
}
interface BoxStub {
  start(launch: Launch): Promise<void>;
  ended(): Promise<void>;
}

const globals = globalThis as unknown as Record<symbol, unknown>;

function passJobs(): PassJobs {
  return (globals[Symbol.for(PASS_JOBS_KEY)] as PassJobs | undefined) ?? {};
}

function boxOf(env: unknown, runId: string): BoxStub {
  const ns = (env as Record<string, { getByName(name: string): BoxStub } | undefined>)[BINDING];
  if (!ns) throw new Error(`this deployment has no ${BINDING} binding for its container passes`);
  return ns.getByName(runId);
}

function hostOf(env: unknown): PassHost {
  const hostFor = globals[Symbol.for(SCOPE_DUE_HOST_KEY)];
  const host = typeof hostFor === 'function' ? (hostFor as (env: unknown) => Partial<PassHost>)(env) : undefined;
  if (typeof host?.serveContainerPass !== 'function') {
    throw new Error(
      "this deployment's scope host serves no container pass door: update @substrat-run/adapter-cloudflare and @substrat-run/vertical-host and push again",
    );
  }
  return host as PassHost;
}

const doorRequest = (path: string, body: unknown) =>
  new Request(`http://${DOOR_HOST}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

globals[Symbol.for(CONTAINER_PASSES_KEY)] ??= {
  placementOf: (_moduleId: string, job: string) => passJobs()[job]?.placement,
  launch: async (launch: Launch) => {
    const { tenantId, scopeId, ticket, placement } = launch;
    await boxOf(scriptEnv, ticket.runId).start({
      tenantId,
      scopeId,
      ticket,
      placement: {
        runtime: placement.runtime,
        instance: placement.instance,
        passDeadlineMs: placement.passDeadlineMs,
        ...(placement.publicRead ? { publicRead: { maxBytes: placement.publicRead.maxBytes } } : {}),
      },
    });
  },
};

export class SubstratPassBox extends DurableObject {
  private container(): PassContainer {
    const c = (this.ctx as unknown as { container?: PassContainer }).container;
    if (!c) throw new Error('this deployment carries no container for its passes');
    return c;
  }

  /** Start one pass's container. A container still running for this run is an earlier pass: it is stopped first. */
  async start(launch: Launch): Promise<void> {
    const c = this.container();
    if (c.running) await c.destroy('a later pass of this run took over').catch(() => undefined);
    const image = launch.placement.runtime === 'node24' ? MANAGED_NODE24 : c.images?.[launch.placement.runtime];
    if (!image) throw new Error(`this deployment carries no image for the runtime '${launch.placement.runtime}'`);
    await this.ctx.storage.delete('ended');
    await this.ctx.storage.put('launch', launch);
    const exports = (this.ctx as unknown as { exports: Record<string, (options: { props: unknown }) => unknown> }).exports;
    const props = { tenantId: launch.tenantId, scopeId: launch.scopeId, ticket: launch.ticket };
    // The door first: a hostname intercept registered after the catch-all would receive nothing.
    await c.interceptOutboundHttp(DOOR_HOST, exports[DOOR_ENTRYPOINT]!({ props }));
    const egress = exports[EGRESS_ENTRYPOINT]!({
      props: { ...props, maxBytes: launch.placement.publicRead?.maxBytes ?? null },
    });
    await c.interceptAllOutboundHttp(egress);
    await c.interceptOutboundHttps('*', egress);
    c.start({
      image,
      instance: launch.placement.instance,
      enableInternet: false,
      entrypoint: ['node', '-e', BOOT],
      env: { NODE_EXTRA_CA_CERTS: INTERCEPT_CA },
      labels: {
        'substrat-tenant': launch.tenantId,
        'substrat-scope': launch.scopeId,
        'substrat-job': launch.ticket.job,
        'substrat-run': launch.ticket.runId,
      },
    });
    await this.ctx.storage.setAlarm(Date.now() + launch.placement.passDeadlineMs);
  }

  /** The pass committed or failed: stop its container once the last reply has landed. */
  async ended(): Promise<void> {
    await this.ctx.storage.put('ended', true);
    await this.ctx.storage.setAlarm(Date.now() + ENDED_GRACE_MS);
  }

  async alarm(): Promise<void> {
    const launch = await this.ctx.storage.get<Launch>('launch');
    const ended = (await this.ctx.storage.get<boolean>('ended')) === true;
    if (launch && !ended) {
      // The deadline: fail the pass on its record. A pass that lost its lease since answers 409, which
      // changes nothing, and the run's next pass is already some other box's business.
      const deadline = `the pass ran past its ${Math.round(launch.placement.passDeadlineMs / 60_000)}-minute deadline`;
      await hostOf(this.env)
        .serveContainerPass(launch.tenantId, launch.scopeId, launch.ticket, doorRequest('/fail', { error: deadline }))
        .catch((err: unknown) => console.error(JSON.stringify({ substrat: 'container-pass', runId: launch.ticket.runId, deadline: String(err) })));
    }
    const c = (this.ctx as unknown as { container?: PassContainer }).container;
    if (c?.running) await c.destroy(ended ? 'the pass ended' : 'the pass ran past its deadline').catch(() => undefined);
    await this.ctx.storage.deleteAll();
  }
}

export class SubstratPassDoor extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const { tenantId, scopeId, ticket } = this.ctx.props as { tenantId: string; scopeId: string; ticket: Ticket };
    return hostOf(this.env).serveContainerPass(tenantId, scopeId, ticket, request, {
      bundle: async () => {
        const job = passJobs()[ticket.job];
        if (!job) throw new Error(`this deployment carries no code for the job '${ticket.job}'`);
        return job.source;
      },
      ended: async () => {
        await boxOf(this.env, ticket.runId).ended();
      },
    });
  }
}

interface EgressProps {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly ticket: Ticket;
  /** The job's declared public read maximum, or null when it declares none. */
  readonly maxBytes: number | null;
}

/**
 * D-86: every request the container makes that is not its door. A job with no `publicRead` is told so;
 * one with it reads public addresses under the rule. Redirects are handed back to the container, so
 * each hop comes through here and is judged on its own. Every verdict is one `egress` line, the
 * request record Workers Logs keeps for the tenant.
 */
export class SubstratPassEgress extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props as EgressProps;
    const url = new URL(request.url);
    const line = (verdict: string, extra: Record<string, unknown> = {}) =>
      console.log(
        JSON.stringify({
          substrat: 'egress',
          verdict,
          tenant: props.tenantId,
          scope: props.scopeId,
          job: props.ticket.job,
          run: props.ticket.runId,
          host: url.hostname,
          method: request.method,
          ...extra,
        }),
      );
    const refuse = (status: number, detail: string) => {
      line('refused', { detail });
      return Response.json({ type: 'about:blank', title: 'public read refused', status, detail }, { status, headers: { 'content-type': 'application/problem+json' } });
    };
    if (props.maxBytes === null) {
      return refuse(403, `the job '${props.ticket.job}' declares no public read, so its container reaches nothing but its door. Declare publicRead on the job in package.json substrat.jobs (D-86)`);
    }
    const domains = String((this.env as unknown as Record<string, unknown>)[PLATFORM_DOMAINS_VAR] ?? '').split(',');
    const why = publicReadRefusal({ method: request.method, url: request.url, hasBody: request.body !== null }, domains);
    if (why) return refuse(403, why);
    const headers = new Headers(request.headers);
    for (const h of PUBLIC_READ_DROPPED_REQUEST_HEADERS) headers.delete(h);
    let upstream: Response;
    try {
      upstream = await fetch(url, { method: request.method, headers, redirect: 'manual', signal: AbortSignal.timeout(PUBLIC_READ_TIMEOUT_MS) });
    } catch (err) {
      line('failed', { detail: String(err) });
      return Response.json({ type: 'about:blank', title: 'public read failed', status: 502, detail: String(err) }, { status: 502, headers: { 'content-type': 'application/problem+json' } });
    }
    const out = new Headers(upstream.headers);
    for (const h of PUBLIC_READ_DROPPED_RESPONSE_HEADERS) out.delete(h);
    const declared = Number(upstream.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > props.maxBytes) {
      await upstream.body?.cancel();
      return refuse(413, `'${url.hostname}' answered with ${declared} bytes, past the ${props.maxBytes} this job's public read may carry`);
    }
    if (!upstream.body) {
      line('public-read', { status: upstream.status, bytes: 0 });
      return new Response(null, { status: upstream.status, headers: out });
    }
    let bytes = 0;
    const max = props.maxBytes;
    const capped = upstream.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          bytes += chunk.byteLength;
          if (bytes > max) {
            line('capped', { status: upstream.status, bytes });
            controller.error(new Error(`the public read passed its ${max}-byte maximum`));
            return;
          }
          controller.enqueue(chunk);
        },
        flush() {
          line('public-read', { status: upstream.status, bytes });
        },
      }),
    );
    return new Response(capped, { status: upstream.status, headers: out });
  }
}
