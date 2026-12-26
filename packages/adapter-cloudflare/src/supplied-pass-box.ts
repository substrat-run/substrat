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
 *   stops the container; a pass that ends stops it shortly after. A container that never reaches its
 *   door fails the pass at once with what stopped it, or after a start window shorter than the lease
 *   (#3995): a pass whose container cannot start is never left to wait out its lease.
 * - **The door.** Every request the container makes to `run.substrat.internal` is handed to the
 *   vertical's own scope host (`serveContainerPass`, through the host the vertical's
 *   `mountPlatformSurface` registered under `substrat.scope-due-host`), so the door runs the kernel
 *   the vertical shipped. The run's identity and lease travel in the door's props, which only this
 *   script can set, so the container holds no credential.
 *
 * - **The public read** (D-86). Every other request the container makes, HTTP or HTTPS, is
 *   intercepted and judged by contracts' `publicReadRefusal`: a job that declares `publicRead` may
 *   `GET` and `HEAD` public addresses, with credentials stripped, the body capped at its declared
 *   maximum and each read written as an `egress` line with its host and bytes. The box follows a
 *   read's redirects itself, each hop judged by the same rule, and at most five of them (D-86). A
 *   job that declares none reaches nothing but its door. The container has no other route out.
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
  PUBLIC_READ_MAX_REDIRECTS,
  PUBLIC_READ_TIMEOUT_MS,
  publicReadRedirect,
  publicReadRefusal,
} from '@substrat-run/contracts/public-read';

const CONTAINER_PASSES_KEY = 'substrat.container-passes';
const PASS_JOBS_KEY = 'substrat.container-pass-jobs';
const SCOPE_DUE_HOST_KEY = 'substrat.scope-due-host';
const BINDING = 'SUBSTRAT_PASSES';
const DOOR_ENTRYPOINT = 'SubstratPassDoor';
const EGRESS_ENTRYPOINT = 'SubstratPassEgress';
/** D-86: the egress worker's `PassPublicReads`, bound by the uploader with the app in its props (contracts' `PASS_PUBLIC_READS_BINDING`). */
const PUBLIC_READS_BINDING = 'SUBSTRAT_PUBLIC_READS';
/** Where the platform's base domains reach the box: a plain-text binding the uploader writes. */
const PLATFORM_DOMAINS_VAR = 'SUBSTRAT_PLATFORM_DOMAINS';
/** D-85, K-70: the scope's pass-record switch (`PASS_RECORDS_BINDING`); `on` counts each read on the pass's record. */
const PASS_RECORDS_VAR = 'SUBSTRAT_PASS_RECORDS';
/** The certificate the HTTPS intercept signs with, which the container's Node must trust. */
const INTERCEPT_CA = '/etc/cloudflare/certs/cloudflare-containers-ca.crt';
const DOOR_HOST = 'run.substrat.internal';
/** The managed image `node24` runs on: Node 24, and no registry image to pull. */
const MANAGED_NODE24 = 'cloudflare/debian-trixie';
/** How long a box waits after its pass ended before it stops the container, so the last reply lands. */
const ENDED_GRACE_MS = 15_000;
/**
 * How long a container has to reach its door before the box fails the pass (#3995). Inside the
 * kernel's three-minute container lease, so the pass fails naming why rather than with the lease's
 * "stopped reporting"; far past the cold start the spike measured (under 12 s on a first pull).
 */
const START_WINDOW_MS = 120_000;
/**
 * The most a container may be kept past its Durable Object going idle: the runtime refuses more than
 * six hours, which is also the longest pass a placement may declare (`CONTAINER_PASS_DEADLINE_MAX_MS`).
 */
const MAX_INACTIVITY_TIMEOUT_MS = 6 * 60 * 60_000;

/**
 * How long the runtime keeps a pass's container once the box is idle. Without one it stops the
 * container shortly after the box goes inactive, and the box IS inactive while its pass runs: the
 * container talks to the door, a separate entrypoint, so nothing reaches the box between `start()`
 * and the pass's end. A pass of more than a minute or two was killed mid-work, its child processes
 * with it. The box's own alarm still ends the container at the deadline; this is only
 * the runtime's leash, so it outlasts the deadline and the grace after a pass ends.
 */
const keepContainerFor = (placement: Placement) =>
  Math.min(MAX_INACTIVITY_TIMEOUT_MS, Math.max(START_WINDOW_MS, placement.passDeadlineMs) + ENDED_GRACE_MS + 60_000);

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
  recordContainerPassEgress?(tenantId: string, scopeId: string, ticket: Ticket, egress: { host: string; bytes: number; requests?: number }): Promise<boolean>;
}
/** The part of `ctx.container` the box uses; the spike measured each call. */
interface PassContainer {
  readonly running: boolean;
  readonly images?: Readonly<Record<string, string>>;
  setInactivityTimeout(durationMs: number): Promise<void>;
  start(options: {
    image: string;
    instance: string;
    enableInternet: boolean;
    entrypoint: string[];
    env: Record<string, string>;
    labels: Record<string, string>;
  }): void;
  destroy(reason?: string): Promise<void>;
  /** Settles when the container stops: rejects with why when it failed, or could not start. */
  monitor(): Promise<void>;
  interceptOutboundHttp(host: string, target: unknown): Promise<void>;
  interceptOutboundHttps(host: string, target: unknown): Promise<void>;
  interceptAllOutboundHttp(target: unknown): Promise<void>;
}
interface BoxStub {
  start(launch: Launch): Promise<void>;
  reached(ticket: Ticket): Promise<void>;
  ended(): Promise<void>;
}
/** One start of the box's container: which, and when. A later start replaces it. */
interface Started {
  readonly id: string;
  readonly at: number;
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

const messageOf = (err: unknown) => String((err as { message?: unknown } | null)?.message ?? err);
const sameTicket = (a: Ticket, b: Ticket) => JSON.stringify(a) === JSON.stringify(b);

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
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    // A box that restarts (a deploy, an eviction) starts without the inactivity timeout `start()` set,
    // and its container would stop as soon as the box is idle again: set it once more.
    const c = (ctx as unknown as { container?: PassContainer }).container;
    if (c?.running) {
      void ctx.blockConcurrencyWhile(async () => {
        const launch = await ctx.storage.get<Launch>('launch');
        if (launch) await c.setInactivityTimeout(keepContainerFor(launch.placement)).catch(() => undefined);
      });
    }
  }

  private container(): PassContainer {
    const c = (this.ctx as unknown as { container?: PassContainer }).container;
    if (!c) throw new Error('this deployment carries no container for its passes');
    return c;
  }

  /**
   * Start one pass's container. A container still running for this run is an earlier pass: it is
   * stopped, after this start is recorded, so its exit is never read as this pass's.
   */
  async start(launch: Launch): Promise<void> {
    const c = this.container();
    const { runtime, instance } = launch.placement;
    const image = runtime === 'node24' ? MANAGED_NODE24 : c.images?.[runtime];
    if (!image) throw new Error(`this deployment carries no image for the runtime '${runtime}'`);
    const started: Started = { id: crypto.randomUUID(), at: Date.now() };
    await this.ctx.storage.delete(['ended', 'reached']);
    await this.ctx.storage.put({ launch, started });
    if (c.running) await c.destroy('a later pass of this run took over').catch(() => undefined);
    const exports = (this.ctx as unknown as { exports: Record<string, (options: { props: unknown }) => unknown> }).exports;
    const props = { tenantId: launch.tenantId, scopeId: launch.scopeId, ticket: launch.ticket };
    // The door first: a hostname intercept registered after the catch-all would receive nothing.
    await c.interceptOutboundHttp(DOOR_HOST, exports[DOOR_ENTRYPOINT]!({ props }));
    const egress = exports[EGRESS_ENTRYPOINT]!({
      props: { ...props, maxBytes: launch.placement.publicRead?.maxBytes ?? null },
    });
    await c.interceptAllOutboundHttp(egress);
    await c.interceptOutboundHttps('*', egress);
    try {
      c.start({
        image,
        instance,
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
    } catch (err) {
      // The launch throws, so the kernel fails the pass with this: nothing is left for the alarm.
      await this.ctx.storage.deleteAll();
      throw new Error(`the container could not start (runtime '${runtime}', instance '${instance}', image '${image}'): ${messageOf(err)}`);
    }
    // #3995: a container that cannot start says so only here, and only some time later. The
    // window's alarm covers a box evicted before it does.
    c.monitor()
      .then(
        () => this.stopped(started.id, undefined),
        (err: unknown) => this.stopped(started.id, err),
      )
      .catch((err: unknown) => console.error(JSON.stringify({ substrat: 'container-pass', runId: launch.ticket.runId, stopped: String(err) })));
    // Arm before yielding: reached() can extend the alarm while the timeout request is pending.
    await Promise.all([
      this.ctx.storage.setAlarm(started.at + Math.min(START_WINDOW_MS, launch.placement.passDeadlineMs)),
      c.setInactivityTimeout(keepContainerFor(launch.placement)),
    ]);
  }

  /** The container reached its door (`GET /bundle`): it started, and the pass's deadline now holds. */
  async reached(ticket: Ticket): Promise<void> {
    const [launch, started] = await Promise.all([this.ctx.storage.get<Launch>('launch'), this.ctx.storage.get<Started>('started')]);
    if (!launch || !started || !sameTicket(launch.ticket, ticket)) return;
    if ((await this.ctx.storage.get<boolean>('ended')) === true || (await this.ctx.storage.get<boolean>('reached')) === true) return;
    await this.ctx.storage.put('reached', true);
    await this.ctx.storage.setAlarm(started.at + launch.placement.passDeadlineMs);
  }

  /**
   * The container `started` stopped. Before its pass ended, that is the pass's end, and the reason is
   * what the runtime gave: the pass fails now, not when its lease runs out.
   */
  private async stopped(id: string, err: unknown): Promise<void> {
    const [launch, started] = await Promise.all([this.ctx.storage.get<Launch>('launch'), this.ctx.storage.get<Started>('started')]);
    if (!launch || started?.id !== id || (await this.ctx.storage.get<boolean>('ended')) === true) return;
    const reached = (await this.ctx.storage.get<boolean>('reached')) === true;
    const why = err === undefined ? undefined : messageOf(err);
    const error = reached
      ? `the container stopped before its pass ended${why ? `: ${why}` : ''}`
      : `the container could not start (runtime '${launch.placement.runtime}', instance '${launch.placement.instance}'): ${why ?? 'it stopped before it reached its door'}`;
    await this.fail(launch, error);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  /** Fail the pass on its record. A pass that lost its lease since answers 409, which changes nothing. */
  private async fail(launch: Launch, error: string): Promise<void> {
    await flushBeforeClose(launch.ticket.runId);
    await hostOf(this.env)
      .serveContainerPass(launch.tenantId, launch.scopeId, launch.ticket, doorRequest('/fail', { error }))
      .catch((err: unknown) => console.error(JSON.stringify({ substrat: 'container-pass', runId: launch.ticket.runId, fail: String(err) })));
  }

  /** The pass committed or failed: stop its container once the last reply has landed. */
  async ended(): Promise<void> {
    await this.ctx.storage.put('ended', true);
    await this.ctx.storage.setAlarm(Date.now() + ENDED_GRACE_MS);
  }

  async alarm(): Promise<void> {
    const launch = await this.ctx.storage.get<Launch>('launch');
    const started = await this.ctx.storage.get<Started>('started');
    const ended = (await this.ctx.storage.get<boolean>('ended')) === true;
    const reached = (await this.ctx.storage.get<boolean>('reached')) === true;
    if (launch && !ended) {
      // The start window, or the deadline: fail the pass on its record, and the run's next pass is
      // some other box's business.
      const { runtime, instance, passDeadlineMs } = launch.placement;
      const waited = Math.round((Date.now() - (started?.at ?? Date.now())) / 1000);
      await this.fail(
        launch,
        reached
          ? `the pass ran past its ${Math.round(passDeadlineMs / 60_000)}-minute deadline`
          : `the container could not start (runtime '${runtime}', instance '${instance}'): it did not reach its door within ${waited} s`,
      );
    }
    const c = (this.ctx as unknown as { container?: PassContainer }).container;
    if (c?.running) await c.destroy(ended ? 'the pass ended' : reached ? 'the pass ran past its deadline' : 'the container did not start').catch(() => undefined);
    await this.ctx.storage.deleteAll();
  }
}

export class SubstratPassDoor extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const { tenantId, scopeId, ticket, flushWaitMs } = this.ctx.props as { tenantId: string; scopeId: string; ticket: Ticket; flushWaitMs?: number };
    // The record takes nothing once the pass is closed: what its bodies have carried goes on first.
    if (request.method === 'POST' && /\/(commit|fail)$/.test(new URL(request.url).pathname)) await flushBeforeClose(ticket.runId, flushWaitMs);
    return hostOf(this.env).serveContainerPass(tenantId, scopeId, ticket, request, {
      bundle: async () => {
        const job = passJobs()[ticket.job];
        if (!job) throw new Error(`this deployment carries no code for the job '${ticket.job}'`);
        await boxOf(this.env, ticket.runId).reached(ticket);
        return job.source;
      },
      ended: async () => {
        await boxOf(this.env, ticket.runId).ended();
      },
    });
  }
}

/** What the egress worker's `PassPublicReads` answers (contracts' `PassPublicReadAdmission`). */
type Admission = { ok: true; day: string; reserved: number; hold: string } | { ok: false; status: number; detail: string; retryAfter?: number };
/** The binding to it. The app is the binding's props, which the uploader writes; the box names only its run's tenant and scope. */
interface PublicReadsBinding {
  admit(claim: { tenantId: string; scopeId: string }, request: { maxBytes: number }): Promise<Admission>;
  settle(claim: { tenantId: string; scopeId: string }, settle: { day: string; hold: string; bytes: number }): Promise<boolean>;
}

interface EgressProps {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly ticket: Ticket;
  /** The job's declared public read maximum, or null when it declares none. */
  readonly maxBytes: number | null;
  /** The chain's time limit; `PUBLIC_READ_TIMEOUT_MS` unless a test injects a small one. */
  readonly timeoutMs?: number;
  /** Unwritten bytes of a host that force a write; `EGRESS_FLUSH_BYTES` unless a test injects a small one. */
  readonly flushBytes?: number;
  /** The longest a write to the record is waited for; `EGRESS_FLUSH_WAIT_MS` unless a test injects a small one. */
  readonly flushWaitMs?: number;
}

/**
 * The bodies of a pass's public reads that have bytes not yet on its record, by run. What a body has
 * carried is counted in memory and written, one write per host, at the first of: the last open body
 * of the run ending, the pass committing or failing (`flushPassEgress`, called by the door before the
 * pass's own close, since the record takes nothing once it is closed), a body's time limit, or
 * `EGRESS_FLUSH_BYTES` unwritten bytes of a host (so a box that dies loses less than that per host,
 * and the writes of a download grow with its size over that, not with its chunks). Per isolate, as the
 * door and the egress hop are two entrypoints of the one script. Where a commit or fail is handled
 * without sight of the open bodies (the box's own `fail()` or a door in another isolate), or the isolate
 * is evicted, the unflushed bytes are LOST, not landed later: the ledger takes nothing once the pass is
 * closed. That under-counts the pass record only (bounded by the 8 MiB flush, per host); the daily
 * budget still counts them, since each hop is settled at what it carried.
 *
 * The run's flushes are one chain (`flushing`): each waits for the one before it, so the flush ahead
 * of a commit never finds nothing owed while an earlier write is still in flight. A write that throws
 * is not retried, whether it threw or the ledger refused it (the pass is closed): the ledger ADDS, so a
 * write whose reply was lost but which landed would be counted twice, and the record stays a lower
 * bound. (Making it idempotent would mean the ledger writing a total instead of an amount to add, which
 * changes `JOB_PASS_EGRESS_SQL` and every caller of `recordPassEgress`, and two isolates' partial totals
 * would overwrite each other.) Every wait on the record is bounded (`EGRESS_FLUSH_WAIT_MS`): the commit
 * or fail goes on when it runs out, with one logged line, since an audit figure never stops a pass.
 */
interface EgressBody {
  host: string;
  bytes: number;
  flushed: number;
  ended: boolean;
  /** Write `bytes` for the body's host; never rejects. */
  send: (bytes: number) => Promise<void>;
}
interface EgressRun {
  bodies: Set<EgressBody>;
  flushing: Promise<void>;
}
const openRuns = new Map<string, EgressRun>();
/** The most a host's bytes wait in memory before they are written: 8 MiB. */
const EGRESS_FLUSH_BYTES = 8 * 1024 * 1024;
/** The longest a write to the record, or a commit or fail waiting for one, is waited for: 5 s. */
const EGRESS_FLUSH_WAIT_MS = 5_000;

/** Flush ahead of a pass's close, for at most `waitMs`: past that the close goes on and the loss is one logged line. */
async function flushBeforeClose(runId: string, waitMs = EGRESS_FLUSH_WAIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    flushPassEgress(runId).then(() => false, () => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), waitMs);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (late) console.error(JSON.stringify({ substrat: 'egress', run: runId, uncounted: 'the pass record did not answer in time, so what its open bodies carried is not on it' }));
}

const unwritten = (run: EgressRun, host: string): number => {
  let n = 0;
  for (const b of run.bodies) if (b.host === host) n += b.bytes - b.flushed;
  return n;
};

/** Write what the run's bodies have carried since the last flush, once per host, after any flush already under way. */
function flushPassEgress(runId: string): Promise<void> {
  const run = openRuns.get(runId);
  if (!run) return Promise.resolve();
  const mine = run.flushing.then(async () => {
    const owed = new Map<string, { bytes: number; send: EgressBody['send'] }>();
    for (const b of run.bodies) {
      const more = b.bytes - b.flushed;
      b.flushed = b.bytes;
      if (more > 0) {
        const o = owed.get(b.host) ?? { bytes: 0, send: b.send };
        o.bytes += more;
        owed.set(b.host, o);
      }
    }
    for (const o of owed.values()) await o.send(o.bytes);
    for (const b of run.bodies) if (b.ended) run.bodies.delete(b);
    if (run.bodies.size === 0 && openRuns.get(runId) === run) openRuns.delete(runId);
  });
  // A link that rejected must not stop the flushes after it.
  run.flushing = mine.catch(() => undefined);
  return mine;
}

/**
 * D-86: every request the container makes that is not its door. A job with no `publicRead` is told so;
 * one with it reads public addresses under the rule. The box follows a read's redirects itself,
 * whatever the container's client asked for (owner decision 2026-12-08): each hop leaves with
 * `redirect: 'manual'`, its next hop is judged by the same rule before anything is sent to it, and a
 * response that would send the read on a sixth redirect is refused. The container gets the answer the
 * chain ended at, under the address it asked for. Every verdict is one `egress` line, the request
 * record Workers Logs keeps for the tenant; a followed hop is a `public-read` line of none of the
 * container's bytes, naming where it went (`to`). While pass records are on, each request that went
 * out is also counted on the pass's record, under its own host, with its bytes (K-70: carried by
 * `job.pass-ended`).
 *
 * Each hop is admitted against the daily budget of its `(tenant, app)` before it is sent, and settled
 * once it is done, through the egress worker's `PassPublicReads` the uploader binds
 * (`SUBSTRAT_PUBLIC_READS`, owner decision 2026-12-09): the budget the app's worker reads are counted
 * against. A hop reserves the job's maximum, and the read is cut off at what it reserved; a redirect's
 * hop is settled at none of its bytes before the next is admitted. Past the budget a read is refused
 * with a 429 that says when it opens (a `budget` line), and a budget that answers no verdict refuses
 * it with a 503 (`unbudgeted`). A script uploaded without the binding reads as it did before it.
 *
 * What a read carried is on the pass record when it is written, not chunk by chunk (a write per chunk
 * grew with the size of a download). The bound: a host's unwritten bytes never pass `EGRESS_FLUSH_BYTES`
 * (8 MiB) when a chunk is handed to the container, so a box or isolate that dies mid-pass leaves the
 * record short by less than that per host, and the bytes in `job.pass-ended` are a lower bound in that
 * case alone (the budget still counts them). A body that ends, is cancelled or fails, a commit or a fail at the door and a body's time
 * limit write what is owed first. Writes per body: the request, one per 8 MiB, one at its end: 2 for a
 * 5 000-chunk 5 MiB body, 129 for a 1 GiB one in 1 MiB chunks (1 025 before).
 *
 * A read that fails, before its answer or in its body, is a `failed` line and an error naming its host
 * alone, as the egress worker's are: the runtime's error is dropped, since it can repeat the address,
 * and an address can be signed (#4880).
 */
export class SubstratPassEgress extends WorkerEntrypoint {
  override async fetch(request: Request): Promise<Response> {
    const props = this.ctx.props as EgressProps;
    // The hop the read is at: the address the container asked for, then each redirect's.
    let url = new URL(request.url);
    const env = this.env as unknown as Record<string, unknown>;
    let sent = false;
    // Awaited where the answer allows, so a read is on the record before the container can commit.
    // `requests` 1 counts the request itself; 0 adds bytes its body delivered.
    // Bounded: a write that never answers is a loss (logged), not a wait the pass or the next write sits in.
    const count = async (bytes: number, requests = 1): Promise<void> => {
      if (!sent || env[PASS_RECORDS_VAR] !== 'on') return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          hostOf(env).recordContainerPassEgress?.(props.tenantId, props.scopeId, props.ticket, { host: url.hostname, bytes, requests }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('the pass record did not answer in time')), props.flushWaitMs ?? EGRESS_FLUSH_WAIT_MS);
          }),
        ]);
      } catch (err) {
        console.error(JSON.stringify({ substrat: 'egress', run: props.ticket.runId, uncounted: messageOf(err) }));
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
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
    // `counted` when the request that went out is already on the record, as a redirect's hop is.
    const refuse = async (status: number, detail: string, counted = false, verdict = 'refused', headers: Record<string, string> = {}) => {
      line(verdict, { detail });
      if (!counted) await count(0);
      return Response.json(
        { type: 'about:blank', title: 'public read refused', status, detail },
        { status, headers: { 'content-type': 'application/problem+json', ...headers } },
      );
    };
    // D-86: the hold the hop in flight has on its (tenant, app)'s budget, and how it is let go.
    const budget = env[PUBLIC_READS_BINDING] as PublicReadsBinding | undefined;
    const claim = { tenantId: props.tenantId, scopeId: props.scopeId };
    let hold: { day: string; reserved: number; hold: string } | undefined;
    const admit = async (maxBytes: number): Promise<Response | undefined> => {
      if (!budget) return undefined;
      let a: Admission;
      try {
        a = await budget.admit(claim, { maxBytes });
      } catch (err) {
        a = { ok: false, status: 503, detail: `the budget public reads are counted against could not be reached, so none is sent; try again: ${messageOf(err)}` };
      }
      if (a.ok) {
        hold = { day: a.day, reserved: a.reserved, hold: a.hold };
        return undefined;
      }
      // Nothing went out for this hop, so it is not counted; a hop before it already was.
      const spent = a.status === 429;
      return refuse(a.status, a.detail, true, spent ? 'budget' : 'unbudgeted', spent && a.retryAfter ? { 'retry-after': String(a.retryAfter) } : {});
    };
    const settle = async (bytes: number): Promise<void> => {
      const held = hold;
      hold = undefined;
      if (!budget || !held) return;
      try {
        // Never past what the hop reserved: the budget gives back the rest.
        await budget.settle(claim, { day: held.day, hold: held.hold, bytes: Math.min(bytes, held.reserved) });
      } catch (err) {
        // Counted at its maximum, as a read nobody finishes is; it never fails the read.
        console.error(JSON.stringify({ substrat: 'egress', run: props.ticket.runId, unsettled: messageOf(err) }));
      }
    };
    if (props.maxBytes === null) {
      return refuse(403, `the job '${props.ticket.job}' declares no public read, so its container reaches nothing but its door. Declare publicRead on the job in package.json substrat.jobs (D-86)`);
    }
    const domains = String((this.env as unknown as Record<string, unknown>)[PLATFORM_DOMAINS_VAR] ?? '').split(',');
    const why = publicReadRefusal({ method: request.method, url: request.url, hasBody: request.body !== null }, domains);
    if (why) return refuse(403, why);
    const headers = new Headers(request.headers);
    for (const h of PUBLIC_READ_DROPPED_REQUEST_HEADERS) headers.delete(h);
    // One time limit for the whole chain, from its first request to its body's end.
    const signal = AbortSignal.timeout(props.timeoutMs ?? PUBLIC_READ_TIMEOUT_MS);
    let upstream: Response;
    for (let redirects = 0; ; redirects++) {
      const over = await admit(props.maxBytes);
      if (over) return over;
      sent = true;
      try {
        upstream = await fetch(url, { method: request.method, headers, redirect: 'manual', signal });
      } catch {
        // The runtime's error is dropped: it can repeat the address, which can be signed (#4880).
        const status = signal.aborted ? 504 : 502;
        const detail = signal.aborted
          ? `'${url.hostname}' did not answer this public read within its time limit`
          : `'${url.hostname}' could not be reached for this public read`;
        await settle(0);
        line('failed', { detail });
        await count(0);
        return Response.json({ type: 'about:blank', title: 'public read failed', status, detail }, { status, headers: { 'content-type': 'application/problem+json' } });
      }
      const next = publicReadRedirect({ status: upstream.status, location: upstream.headers.get('location') }, url.href);
      if (next === null) break;
      // A hop of the chain: its body never reaches the container, so it is a read of none of its bytes.
      await upstream.body?.cancel();
      // Settled before the next hop is admitted, so the chain never holds its own reservation against itself.
      await settle(0);
      line('public-read', { status: upstream.status, bytes: 0, ...('url' in next ? { to: new URL(next.url).hostname } : {}) });
      await count(0);
      const from = url.hostname;
      const stop = (detail: string) => refuse(403, `'${from}' answered this public read with a redirect, and it is not followed: ${detail}`, true);
      if ('refusal' in next) return stop(next.refusal);
      if (redirects === PUBLIC_READ_MAX_REDIRECTS) return stop(`a public read follows at most ${PUBLIC_READ_MAX_REDIRECTS} redirects, and this would be one more`);
      const hop = publicReadRefusal({ method: request.method, url: next.url, hasBody: false }, domains);
      if (hop) return stop(`its next hop is not a public read: ${hop}`);
      url = new URL(next.url);
    }
    const out = new Headers(upstream.headers);
    for (const h of PUBLIC_READ_DROPPED_RESPONSE_HEADERS) out.delete(h);
    // The most this read may carry: the job's maximum, within what the budget reserved for it.
    const max = Math.min(props.maxBytes, hold?.reserved ?? props.maxBytes);
    // A HEAD, a 1xx, a 204 or a 304 carries no body whatever its content-length says (a HEAD repeats
    // the length the GET would carry), so only a response that can have one is capped by it.
    const bodiless =
      request.method.toUpperCase() === 'HEAD' || upstream.status < 200 || upstream.status === 204 || upstream.status === 304;
    const declared = Number(upstream.headers.get('content-length') ?? NaN);
    if (!bodiless && Number.isFinite(declared) && declared > max) {
      await upstream.body?.cancel();
      await settle(0);
      return refuse(413, `'${url.hostname}' answered with ${declared} bytes, past the ${max} this job's public read may carry`);
    }
    if (!upstream.body) {
      await settle(0);
      line('public-read', { status: upstream.status, bytes: 0 });
      await count(0);
      return new Response(null, { status: upstream.status, headers: out });
    }
    let bytes = 0;
    const reader = upstream.body.getReader();
    // The request is on the record before the container has the answer, so a pass that reads only the
    // status and commits still carries it. The bytes are counted in memory as the body streams and
    // written ONCE (`requests` 0), when the body ends: whichever of its end, its failure, the cap, the
    // container cancelling it or the chain's time limit comes first. A write per chunk was a call to the
    // scope and an upsert each, so a download's writes grew with its size. The cap does not read the
    // record: it is `total > max`, in memory, before a chunk is handed over, as it always was.
    const body: EgressBody = {
      host: url.hostname,
      bytes: 0,
      flushed: 0,
      ended: false,
      send: (n) => count(n, 0),
    };
    const runId = props.ticket.runId;
    const run = openRuns.get(runId) ?? openRuns.set(runId, { bodies: new Set(), flushing: Promise.resolve() }).get(runId)!;
    run.bodies.add(body);
    const flushBytes = props.flushBytes ?? EGRESS_FLUSH_BYTES;
    const record = async (force = false): Promise<void> => {
      if (body.ended && !force) return;
      body.ended = true;
      // The last open body of the run writes for them all; the others wait for it, or for the door.
      if (force || [...run.bodies].every((b) => b.ended)) await flushPassEgress(runId);
    };
    // A body nobody ends or cancels is still on the record by the time the chain's limit passes.
    signal.addEventListener('abort', () => void record(true), { once: true });
    const capped = new ReadableStream<Uint8Array>({
      async pull(controller) {
        let next: ReadableStreamReadResult<Uint8Array>;
        try {
          next = await reader.read();
        } catch {
          // The host went away, or the time limit passed: settled at what reached the container, and
          // the runtime's error dropped, since it can repeat the address (#4880).
          const detail = signal.aborted
            ? `'${url.hostname}' did not finish this public read within its time limit`
            : `'${url.hostname}' stopped answering this public read before its body ended`;
          await record();
          await settle(bytes);
          line('failed', { status: upstream.status, bytes, detail });
          controller.error(new Error(detail));
          return;
        }
        if (next.done) {
          await record();
          await settle(bytes);
          line('public-read', { status: upstream.status, bytes });
          controller.close();
          return;
        }
        // A chunk past the cap is never handed over, so it is never counted.
        const total = bytes + next.value.byteLength;
        if (total > max) {
          line('capped', { status: upstream.status, bytes: total });
          await reader.cancel().catch(() => {});
          await record();
          await settle(total);
          controller.error(new Error(`the public read passed its ${max}-byte maximum`));
          return;
        }
        bytes = total;
        body.bytes = total;
        // What a host has carried is never more than `flushBytes` ahead of its record when a chunk is handed over.
        if (unwritten(run, body.host) >= flushBytes) await flushPassEgress(runId);
        controller.enqueue(next.value);
      },
      cancel: async (reason) => {
        await record();
        await settle(bytes);
        await reader.cancel(reason);
      },
      // No speculative pull: a chunk is read, and counted, only when the container asks for one.
    }, { highWaterMark: 0 });
    await count(0);
    return new Response(capped, { status: upstream.status, headers: out });
  }
}
