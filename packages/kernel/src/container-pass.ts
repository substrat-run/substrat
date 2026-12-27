/**
 * A declared job's pass, run in a container the platform supplies (D-85, #3752).
 *
 * A job run (#1577) is driven where it always was: the scope's own drive claims a due run, begins its
 * pass under a lease, and invokes the job's handler. For a job its package places in a container, that
 * handler is `containerPassRegistration`'s: it DETACHES the pass (`pass.detach()`), asks the host's
 * launcher to start a container for it, and returns. The drive is done with it; the lease is not. The
 * container's code then reaches its run through one door, `serveContainerPassDoor`, which the platform
 * serves on a hostname only the container can reach (`run.substrat.internal` on the hosted platform),
 * and every write there is the kernel's detached-pass function, conditional on the lease:
 *
 * - `GET /pass` — the run, its payload, the cursor and counters the last commit left, and how often to
 *   renew;
 * - `POST /renew` — the lease, renewed; a pass that stops renewing loses its run to the next drive,
 *   which takes it over and charges the attempt (#2034), so a container that dies is a failed attempt
 *   on the run's record, never a run that waits forever;
 * - `POST /step/begin`, `POST /step/record` — a step's memo, as `pass.step` keeps it in-process;
 * - `POST /commit`, `POST /fail` — the pass's end, written as an in-process pass's is;
 * - `GET /files/:id`, `POST /files` — the run's module's files, as `system:<module>` (the target's
 *   read key to open, its write key to put).
 *
 * The container holds no token, no credential and no scope stub. The lease owner never leaves the
 * host: the door adds it. That is the whole of a pass's authority: its run, its module's files, and
 * the egress its job declares (D-86), which the platform judges outside the container.
 *
 * Where the pass's code comes from is the host's: on the hosted platform the release carries each
 * job's bundle and the door serves it (`GET /bundle`); locally the bundle is imported in-process
 * (`localContainerPasses`).
 */
import { attachmentRecord, entityRef, substratError, type AttachmentRecord, type ModuleId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { OpenedAttachmentStream } from './attachment-bytes.js';
import { bytesStream, isSizedByteStream, type ByteStream, type SizedByteStream } from './byte-stream.js';
import type { ConnectorRequestInit, ConnectorResponse, ExecutorRetryPolicy, FetchLike } from './connector-transport.js';
import {
  detachedPassCommit,
  detachedPassFail,
  detachedPassRenew,
  detachedPassStepBegin,
  detachedPassStepRecord,
  type DetachedPassTicket,
  type JobPassOutcome,
  type JobRegistration,
  type JobRunStore,
} from './job-run.js';
import { message } from './map-bounded.js';
import type { AttachmentUploadInput } from './scope-host.js';
import { ulid } from './ulid.js';

declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new () => { decode(input: Uint8Array): string };

export {
  CONTAINER_INSTANCES,
  CONTAINER_PASS_DEADLINE_DEFAULT_MS,
  CONTAINER_PASS_DEADLINE_MAX_MS,
  CONTAINER_PASS_CONCURRENCY_DEFAULT,
  CONTAINER_PASS_CONCURRENCY_MAX,
  CONTAINER_RUNTIMES,
  containerPassConcurrencyOf,
  containerPlacementOf,
  type ContainerPlacement,
  type ContainerRuntime,
} from '@substrat-run/contracts';
import { containerPassConcurrencyOf, type ContainerPlacement } from '@substrat-run/contracts';

/**
 * A container pass's lease. Short, so a container that dies is taken over within minutes rather than
 * the in-process default's quarter hour; the pass renews it every third (`renewEveryMs`).
 */
export const CONTAINER_PASS_LEASE_MS = 3 * 60_000;

/** What a launcher is handed to start one pass. */
export interface ContainerPassLaunch {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
  readonly placement: ContainerPlacement;
  /** The lease and the run as the claim left it. The launcher keeps it on the host side of the door. */
  readonly ticket: DetachedPassTicket;
  /**
   * The door's dependencies, when the host can hand them over in-process (the pure host, a test).
   * The hosted launcher builds its own beside the container, from the scope it names.
   */
  readonly door?: () => Promise<ContainerPassDoorDeps>;
}

/**
 * What starts container passes for a host: which declared jobs it places, and how it starts one. On
 * the hosted platform the platform entry publishes one (`registerContainerPasses`); a pure host takes
 * one as an option (`localContainerPasses`).
 */
export interface ContainerPassLauncher {
  /** The job's placement, or undefined when this launcher does not place it. */
  placementOf(moduleId: ModuleId, job: string): ContainerPlacement | undefined;
  /**
   * Start the pass and return once it is started: the container runs on after this returns. A throw
   * fails the pass, as a throwing handler does; the lease is released by that failure.
   */
  launch(launch: ContainerPassLaunch): Promise<void>;
}

/**
 * #3823: the note a container pass that waited for a slot reports (`deferred`). Not on the run's
 * record: a wait is no attempt and no error.
 */
export const CONTAINER_PASS_AT_CAPACITY = 'container_pass_at_capacity';

/** The global key the platform entry publishes its launcher under, as `SCOPE_DUE_HOST_KEY` is published. */
export const CONTAINER_PASSES_KEY = 'substrat.container-passes';

/** Publish this script's launcher. The platform entry calls it; nothing else should. */
export function registerContainerPasses(launcher: ContainerPassLauncher): void {
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(CONTAINER_PASSES_KEY)] = launcher;
}

/** The launcher this script's platform entry published, if any. */
export function registeredContainerPasses(): ContainerPassLauncher | undefined {
  const value = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(CONTAINER_PASSES_KEY)];
  return value && typeof (value as ContainerPassLauncher).launch === 'function' ? (value as ContainerPassLauncher) : undefined;
}

/**
 * The registration a host drives a container-placed job with, or undefined when the launcher does not
 * place it. Its handler detaches the pass and launches it; the pass's end is written by the container
 * through the door. The lease is `CONTAINER_PASS_LEASE_MS`.
 */
export function containerPassRegistration(
  launcher: ContainerPassLauncher | undefined,
  run: { readonly id: string; readonly module_id: string; readonly job: string },
  context: {
    tenantId: TenantId;
    scopeId: ScopeId;
    door?: (ticket: DetachedPassTicket) => Promise<ContainerPassDoorDeps>;
    /**
     * D-85: the scope's store, when it records passes (`JobRunStore.openPass`). The pass's record opens
     * under its lease before its container starts, and a pass that lost its run starts none.
     */
    record?: Pick<JobRunStore, 'openPass'>;
    /**
     * #3823: the scope's store, counting the job's passes running now (`JobRunStore.livePasses`). A
     * pass with `containerPassConcurrencyOf(placement)` of them running waits without an attempt, so
     * no more containers than the job declares (or the platform's default) run in one scope at once.
     */
    slots?: Pick<JobRunStore, 'livePasses' | 'passSlot'>;
  },
): JobRegistration | undefined {
  const placement = launcher?.placementOf(run.module_id as ModuleId, run.job);
  if (!launcher || !placement) return undefined;
  const door = context.door;
  const record = context.record;
  const slots = context.slots;
  const max = containerPassConcurrencyOf(placement);
  let parkable = false;
  return {
    leaseMs: CONTAINER_PASS_LEASE_MS,
    ...(placement.retry ? { retry: placement.retry } : {}),
    // A pass that waits is parked, and the write that ends one frees its slot (`releaseFreeSlots`): only
    // against a scope object that answers the slot question. One that does not (an older object, or an
    // older supervisor in front of it) is asked how many run, as before, and its waiters wait their minute.
    ...(slots?.passSlot || slots?.livePasses ? { slots: max, parks: () => parkable } : {}),
    ...(slots?.passSlot || slots?.livePasses
      ? {
          admit: async () => {
            const slot = slots.passSlot ? await slots.passSlot(run.module_id, run.job, run.id, max) : null;
            parkable = slot !== null;
            if (slot !== null) {
              return slot.admitted
                ? null
                : `${CONTAINER_PASS_AT_CAPACITY}: ${slot.live} of ${max} of job '${run.job}' running in this scope, ${slot.ahead} waiting before this run`;
            }
            const live = slots.livePasses ? await slots.livePasses(run.module_id, run.job, run.id) : 0;
            return live >= max ? `${CONTAINER_PASS_AT_CAPACITY}: ${live} of ${max} of job '${run.job}' running in this scope` : null;
          },
        }
      : {}),
    handler: async (pass) => {
      const ticket = pass.detach();
      if (record?.openPass) {
        const open = { id: ulid(), runId: ticket.runId, owner: ticket.owner, runtime: placement.runtime, instanceType: placement.instance };
        // The lease is gone: the pass that took the run over starts its own container.
        if (!(await record.openPass(open))) return { detached: true };
      }
      await launcher.launch({ tenantId: context.tenantId, scopeId: context.scopeId, placement, ticket, ...(door ? { door: () => door(ticket) } : {}) });
      return { detached: true };
    },
  };
}

// -- the door ---------------------------------------------------------------------------------------

/** The run's module's files, as a container pass reaches them: `system:<module>`'s read and write. */
export interface ContainerPassFiles {
  openStream(attachmentId: string): Promise<OpenedAttachmentStream | null>;
  upload(input: AttachmentUploadInput): Promise<AttachmentRecord>;
}

export interface ContainerPassDoorDeps {
  readonly store: JobRunStore;
  readonly ticket: DetachedPassTicket;
  readonly now: () => string;
  /** The pass's bundle, when the door serves it (the hosted runtime boots from `GET /bundle`). */
  readonly bundle?: () => Promise<string>;
  readonly files?: () => Promise<ContainerPassFiles>;
  /** Told once the pass has ended through the door, with how; the container is then stopped. */
  readonly ended?: (outcome: JobPassOutcome) => void | Promise<void>;
}

/** What `GET /pass` answers. */
export interface ContainerPassStart {
  readonly run: { readonly id: string; readonly module: string; readonly job: string; readonly instance: string };
  readonly payload: unknown;
  readonly cursor: unknown;
  readonly counters: Readonly<Record<string, number>>;
  readonly definitionVersion: number | null;
  /** Renew at least this often, or the lease lapses and the run is taken over. */
  readonly renewEveryMs: number;
}

/**
 * One request to the door, structurally: a web `Request` is made one by `passDoorRequestOf`, and the
 * in-process runner builds one directly. The kernel carries no platform typings (as `FetchLike`).
 */
export interface PassDoorRequest {
  readonly method: string;
  /** The URL's path, without its query. */
  readonly path: string;
  header(name: string): string | null;
  text(): Promise<string>;
  readonly body: ByteStream | null;
}

/** The door's answer, structurally; a host makes it a web `Response` (`body` a string, a sized stream or none). */
export interface PassDoorReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | SizedByteStream | null;
}

/** A web `Request` (Node, workerd), as the door reads it. */
export function passDoorRequestOf(request: {
  readonly method: string;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  readonly body: unknown;
}): PassDoorRequest {
  return {
    method: request.method,
    path: pathOf(request.url),
    header: (name) => request.headers.get(name),
    text: () => request.text(),
    body: (request.body ?? null) as ByteStream | null,
  };
}

/** The hostname the door answers on, inside the container. Nothing else there is reachable unless declared (D-86). */
export const CONTAINER_PASS_DOOR_HOST = 'run.substrat.internal';

/** The largest JSON body the door reads (a commit's cursor, a step's result). Files go by their own route. */
export const CONTAINER_PASS_DOOR_JSON_MAX = 1_000_000;

/** The largest file a pass may put, in bytes. */
export const CONTAINER_PASS_FILE_MAX = 2 * 1024 * 1024 * 1024;

/** The header a file's record travels in: on `GET /files/:id` the record, on `POST /files` the target and name. */
export const CONTAINER_PASS_FILE_HEADER = 'x-substrat-attachment';

const json = (body: unknown, status = 200): PassDoorReply => ({
  status,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const empty = (): PassDoorReply => ({ status: 204, headers: {}, body: null });
const lost = (): PassDoorReply => json({ error: 'lease_lost', message: 'this pass no longer holds its run' }, 409);
const refused = (status: number, error: string, message: string): PassDoorReply => json({ error, message }, status);

/**
 * Serve one request from a container pass. Every route but `/pass` and `/bundle` writes under the
 * ticket's lease; `409 lease_lost` tells the pass to stop. A malformed request is a 400 the pass reads,
 * never a write.
 */
export async function serveContainerPassDoor(request: PassDoorRequest, deps: ContainerPassDoorDeps): Promise<PassDoorReply> {
  const { method, path } = request;
  const { store, ticket, now } = deps;
  try {
    if (method === 'GET' && path === '/pass') {
      const start: ContainerPassStart = {
        run: { id: ticket.runId, module: ticket.moduleId, job: ticket.job, instance: ticket.instance },
        payload: ticket.payload,
        cursor: ticket.cursor,
        counters: ticket.counters,
        definitionVersion: ticket.definitionVersion,
        renewEveryMs: Math.floor(ticket.leaseMs / 3),
      };
      return json(start);
    }
    if (method === 'GET' && path === '/bundle') {
      if (!deps.bundle) return refused(404, 'no_bundle', 'this door serves no bundle');
      return { status: 200, headers: { 'content-type': 'text/javascript' }, body: await deps.bundle() };
    }
    if (method === 'POST' && path === '/renew') {
      return (await detachedPassRenew(store, ticket)) ? empty() : lost();
    }
    if (method === 'POST' && path === '/step/begin') {
      const body = await readJson(request);
      const begun = await detachedPassStepBegin(store, ticket, stringField(body, 'name'), optionalInt(body, 'maxAttempts'));
      return begun.held ? json(begun) : lost();
    }
    if (method === 'POST' && path === '/step/record') {
      const body = await readJson(request);
      const outcome =
        typeof body.error === 'string' ? { error: body.error } : { result: JSON.stringify(body.result === undefined ? null : body.result) };
      const held = await detachedPassStepRecord(store, ticket, stringField(body, 'name'), requiredInt(body, 'attempt'), outcome, now);
      return held ? empty() : lost();
    }
    if (method === 'POST' && path === '/commit') {
      const body = await readJson(request);
      const done = body.done === true;
      // A finished run's result is its last cursor: what the run-ended event carries as `result`.
      const result = done && 'result' in body ? { done, cursor: body.result } : 'cursor' in body ? { done, cursor: body.cursor } : { done };
      const counters = (body.counters ?? {}) as Record<string, unknown>;
      if (typeof counters !== 'object' || counters === null || Array.isArray(counters)) {
        return refused(400, 'validation_failed', "'counters' is an object of numbers");
      }
      const outcome = await detachedPassCommit(store, ticket, result, counters, now);
      if (outcome.status !== 'superseded') await deps.ended?.(outcome);
      return outcome.status === 'superseded' ? lost() : json(outcome);
    }
    if (method === 'POST' && path === '/fail') {
      const body = await readJson(request);
      const step = typeof body.step === 'object' && body.step !== null ? (body.step as Record<string, unknown>) : undefined;
      const outcome = await detachedPassFail(
        store,
        ticket,
        typeof body.error === 'string' && body.error ? body.error : 'the pass failed without saying why',
        now,
        step ? { attempts: requiredInt(step, 'attempts'), maxAttempts: optionalInt(step, 'maxAttempts') } : undefined,
      );
      if (outcome.status !== 'superseded') await deps.ended?.(outcome);
      return outcome.status === 'superseded' ? lost() : json(outcome);
    }
    if (path === '/files' || path.startsWith('/files/')) return await serveFiles(request, deps);
    return refused(404, 'not_found', `no door route ${method} ${path}`);
  } catch (err) {
    const code = (err as { code?: string }).code;
    const status = code === 'forbidden' ? 403 : code === 'not_found' ? 404 : 400;
    return refused(status, code ?? 'bad_request', message(err));
  }
}

/**
 * #3823: the scope's one look before a drive: for each container-placed job its modules declare, the
 * waiting runs that fit the job's free slots are made due (`JobRunStore.releaseSlots`). The pass that
 * ends frees its slot in its own end's transaction; this finds the slot nothing reported (a container
 * that died, whose lease ran out) and the cap a promote raised. Answers how many runs it made due.
 */
export async function releaseParkedPasses(
  launcher: ContainerPassLauncher | undefined,
  store: Pick<JobRunStore, 'releaseSlots'>,
  jobs: Iterable<{ readonly moduleId: string; readonly job: string }>,
): Promise<number> {
  if (!launcher || !store.releaseSlots) return 0;
  let released = 0;
  for (const { moduleId, job } of jobs) {
    const placement = launcher.placementOf(moduleId as ModuleId, job);
    if (placement) released += await store.releaseSlots(moduleId, job, containerPassConcurrencyOf(placement));
  }
  return released;
}

async function serveFiles(request: PassDoorRequest, deps: ContainerPassDoorDeps): Promise<PassDoorReply> {
  if (!deps.files) return refused(404, 'no_files', 'this door gives the pass no files');
  const { method, path } = request;
  if (!(method === 'GET' && path.startsWith('/files/')) && !(method === 'POST' && path === '/files')) {
    return refused(405, 'method_not_allowed', `${method} ${path}`);
  }
  // Renewing first ties a file request to a live lease: a pass that lost its run reaches no file.
  if (!(await detachedPassRenew(deps.store, deps.ticket))) return lost();
  const files = await deps.files();
  if (method === 'GET') {
    const id = decodeURIComponent(path.slice('/files/'.length));
    const opened = await files.openStream(id);
    if (!opened) return refused(404, 'not_found', `no attachment ${id} the run's module may read`);
    return {
      status: 200,
      headers: {
        'content-type': opened.contentType,
        'content-length': String(opened.body.length),
        [CONTAINER_PASS_FILE_HEADER]: JSON.stringify(opened.record),
      },
      body: opened.body,
    };
  }
  const meta = parseHeaderJson(request.header(CONTAINER_PASS_FILE_HEADER));
  if (!meta) return refused(400, 'bad_request', `${CONTAINER_PASS_FILE_HEADER} names the entity, filename and content type`);
  const length = Number(request.header('content-length'));
  if (!Number.isSafeInteger(length) || length < 0) return refused(411, 'length_required', 'a file is put with its content-length');
  if (length > CONTAINER_PASS_FILE_MAX) return refused(413, 'too_large', `a pass puts files of at most ${CONTAINER_PASS_FILE_MAX} bytes`);
  if (!request.body) return refused(400, 'bad_request', 'a file is put with a body');
  const record = await files.upload({
    entity: entityRef.parse(meta.entity),
    filename: stringField(meta, 'filename'),
    contentType: stringField(meta, 'contentType'),
    visibility: meta.visibility === 'customer' ? 'customer' : 'internal',
    body: { stream: request.body, length },
  });
  return json(attachmentRecord.parse(record), 201);
}

function parseHeaderJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function readJson(request: PassDoorRequest): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > CONTAINER_PASS_DOOR_JSON_MAX) {
    throw substratError('validation_failed', `a door request is at most ${CONTAINER_PASS_DOOR_JSON_MAX} bytes of JSON`);
  }
  let value: unknown;
  try {
    value = text ? JSON.parse(text) : {};
  } catch {
    throw substratError('validation_failed', 'a door request is JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw substratError('validation_failed', 'a door request is a JSON object');
  return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  if (typeof v !== 'string' || v.length === 0) throw substratError('validation_failed', `'${key}' is a non-empty string`);
  return v;
}

function requiredInt(body: Record<string, unknown>, key: string): number {
  const v = body[key];
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw substratError('validation_failed', `'${key}' is an integer`);
  return v;
}

function optionalInt(body: Record<string, unknown>, key: string): number | undefined {
  return body[key] === undefined ? undefined : requiredInt(body, key);
}

/** `http://host/a/b?c` → `/a/b`. */
function pathOf(url: string): string {
  const m = /^[a-z]+:\/\/[^/?#]*([^?#]*)/i.exec(url);
  const path = m ? m[1]! : url.replace(/[?#].*$/, '');
  return path === '' ? '/' : path;
}

function hostOf(url: string): string {
  return /^[a-z]+:\/\/([^/?#:]*)/i.exec(url)?.[1]?.toLowerCase() ?? '';
}

// -- running passes in-process ----------------------------------------------------------------------

/** What a pass's bundle exports by default (`containerPass` in `@substrat-run/kernel/container-pass`). */
export type ContainerPassEntry = (env: ContainerPassEnv) => Promise<void>;

/** What a pass's entry is handed: the door's origin, and the `fetch` that reaches it. */
export interface ContainerPassEnv {
  readonly door: string;
  readonly fetch: FetchLike;
}

/** One job a local launcher runs: where it is placed, its pass's entry, and optionally its own `fetch`. */
export interface LocalContainerPassJob {
  readonly placement: ContainerPlacement;
  readonly entry: ContainerPassEntry;
  /** What this job's passes reach for every host but the door (#3824). Absent: the launcher's own `fetch`. */
  readonly fetch?: FetchLike;
}

/** A launcher that runs each pass in this process, against a door served in-process. */
export interface LocalContainerPasses extends ContainerPassLauncher {
  /** Resolves when every pass started so far has ended. For a test, or a dev server shutting down. */
  settled(): Promise<void>;
}

/**
 * Run container passes in this process: each job's entry is called with a `fetch` that reaches the
 * door in-process. For the pure host, `substrat dev` and the contract suites: the same door and the
 * same detached-pass rules as the hosted container, without the container.
 *
 * `fetch` is what the pass's `fetch` falls back to for every host but the door; left out, a pass
 * reaches nothing but its door. A job's own `fetch` takes its place for that job's passes alone
 * (#3824), so a job whose placement declares a public read (D-86) can reach a feed locally while
 * another job, which declares none, still reaches nothing but its door, as each would hosted. An entry
 * that throws fails its pass, as a container that exits without ending its pass is failed by its
 * deadline on the hosted platform.
 */
export function localContainerPasses(options: {
  readonly jobs: Readonly<Record<string, LocalContainerPassJob>>;
  /** The fallback for every job that names no `fetch` of its own. */
  readonly fetch?: FetchLike;
}): LocalContainerPasses {
  const running = new Set<Promise<void>>();
  return {
    placementOf: (_moduleId, job) => options.jobs[job]?.placement,
    async launch(launch) {
      const job = options.jobs[launch.ticket.job];
      if (!job) throw new Error(`no local entry for job '${launch.ticket.job}'`);
      if (!launch.door) throw new Error('a local container pass needs its host to hand over the door');
      const deps = await launch.door();
      let ended = false;
      const door: ContainerPassDoorDeps = {
        ...deps,
        ended: async (outcome) => {
          ended = true;
          await deps.ended?.(outcome);
        },
      };
      const outside = job.fetch ?? options.fetch;
      const doorFetch: FetchLike = async (input, init) => {
        if (hostOf(input) !== CONTAINER_PASS_DOOR_HOST) {
          if (!outside) throw new Error(`a local pass of '${launch.ticket.job}' reaches only its door, not ${hostOf(input)}`);
          return outside(input, init);
        }
        return responseOf(await serveContainerPassDoor(await doorRequestOf(input, init), door));
      };
      const run = job
        .entry({ door: `http://${CONTAINER_PASS_DOOR_HOST}`, fetch: doorFetch })
        .then(
          async () => {
            if (!ended) await detachedPassFail(deps.store, deps.ticket, 'the pass returned without committing or failing', deps.now);
          },
          async (err: unknown) => {
            if (!ended) await detachedPassFail(deps.store, deps.ticket, message(err), deps.now);
          },
        )
        .catch(() => undefined);
      const tracked: Promise<void> = run.finally(() => running.delete(tracked));
      running.add(tracked);
    },
    async settled() {
      while (running.size > 0) await Promise.all([...running]);
    },
  };
}

async function doorRequestOf(input: string, init: ConnectorRequestInit | undefined): Promise<PassDoorRequest> {
  const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const raw = await sizedBodyOf(init?.body, headers['content-length']);
  const sized = isSizedByteStream(raw) ? raw : undefined;
  if (sized && headers['content-length'] === undefined) headers['content-length'] = String(sized.length);
  return {
    method: (init?.method ?? 'GET').toUpperCase(),
    path: pathOf(input),
    header: (name) => headers[name.toLowerCase()] ?? null,
    text: async () => {
      if (raw === undefined) return '';
      if (typeof raw === 'string') return raw;
      return new TextDecoder().decode(isSizedByteStream(raw) ? await readAll(raw) : raw);
    },
    body:
      raw === undefined
        ? null
        : isSizedByteStream(raw)
          ? raw.stream
          : bytesStream(typeof raw === 'string' ? new TextEncoder().encode(raw) : raw).stream,
  };
}

function responseOf(reply: PassDoorReply): ConnectorResponse {
  const body = reply.body;
  const bytes = async (): Promise<Uint8Array> =>
    body === null ? new Uint8Array(0) : typeof body === 'string' ? new TextEncoder().encode(body) : readAll(body);
  return {
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    text: async () => new TextDecoder().decode(await bytes()),
    json: async () => JSON.parse(new TextDecoder().decode(await bytes())) as unknown,
    arrayBuffer: async () => {
      const b = await bytes();
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    },
    body: body === null ? null : typeof body === 'string' ? bytesStream(new TextEncoder().encode(body)).stream : body.stream,
    headers: { get: (name: string) => reply.headers[name.toLowerCase()] ?? null },
  };
}

/**
 * The body a pass's `fetch` handed the in-process door, with a plain stream made sized again. The
 * pass SDK sends through `fetchLikeOf`, as a pass does hosted, which turns a `SizedByteStream` into
 * the plain stream a runtime `fetch` takes, its length in `content-length` off workerd and on the
 * wire alone on it. Given a `content-length`, the stream goes on as it is, sized by it, so a large
 * file streams to the door and the door's own length checks see it before any byte is read; the
 * stream `knownLengthInit` built already errors on a count that does not match. Without one (on
 * workerd, where there is no wire in process to carry it), the stream is read whole, so the door
 * sees the body and the length it would have been sent.
 */
async function sizedBodyOf(body: unknown, contentLength: string | undefined): Promise<ConnectorRequestInit['body']> {
  if (typeof (body as { getReader?: unknown } | null | undefined)?.getReader !== 'function') return body as ConnectorRequestInit['body'];
  const length = contentLength === undefined || contentLength.trim() === '' ? NaN : Number(contentLength);
  if (Number.isSafeInteger(length) && length >= 0) return { stream: body as ByteStream, length };
  const reader = (body as ByteStream).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytesStream(bytes);
}

/** A sized stream's bytes, read whole; for the in-process runner's buffered reads, held to its declared length. */
async function readAll(body: SizedByteStream): Promise<Uint8Array> {
  const out = new Uint8Array(body.length);
  const reader = body.stream.getReader();
  let at = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (at + value.byteLength > out.byteLength) throw new Error(`a stream carried more than its declared ${body.length} bytes`);
      out.set(value, at);
      at += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (at !== out.byteLength) throw new Error(`a stream carried ${at} of its declared ${body.length} bytes`);
  return out;
}
