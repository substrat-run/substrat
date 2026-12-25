/**
 * The event a declared job's run writes when it ends (D-85, #3752).
 *
 * When a run a module declared (`ModuleRegistration.jobs`) reaches `done` or `failed`, the
 * transaction that writes the outcome also writes one `job.run-ended` event to the scope's outbox.
 * It travels like any event, and the app consumes it with an ordinary consumer: that is where it
 * marks an episode published, or shows the import's error. Nothing polls.
 *
 * The kernel writes it (`KERNEL_AUTHORED`), so an operation cannot forge a run's end. The entity is
 * the run itself (`job-run`, its id). The payload names the run and its outcome, never the run's
 * start payload: that is the caller's data, and an ending says what happened to it, not what it was.
 * A run of a job no module declares (the kernel's own text run, a host's `startJobRun`) writes none.
 */
import { z } from 'zod';
import { publicReadDeclarationOf } from './public-read.js';

export const JOB_RUN_ENDED = 'job.run-ended';

/** The `entityType` of a `job.run-ended` event: the run's own id is its `entityId`. */
export const JOB_RUN_ENTITY_TYPE = 'job-run';

export const jobRunEndedPayload = z.strictObject({
  runId: z.string().min(1),
  /** The module that declared the job, and the job's name: together, what the run was. */
  module: z.string().min(1),
  job: z.string().min(1),
  instance: z.string().min(1),
  status: z.enum(['done', 'failed']),
  /** The definition version the run started in (D-85), so a consumer knows which shape it holds. */
  definitionVersion: z.number().int().positive(),
  /** What the last committed pass counted, as the run's record holds it. */
  counters: z.record(z.string(), z.number()),
  /** Why it failed; null on `done`. */
  lastError: z.string().nullable(),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  /**
   * A `done` run's result: the cursor its last pass committed, which a container pass that ends with
   * `{ done: true, result }` sets to that result (#3752). Absent on `failed`, and on a run that ended
   * with no cursor.
   */
  result: z.unknown().optional(),
});
export type JobRunEndedPayload = z.infer<typeof jobRunEndedPayload>;

/**
 * The event a container pass writes when its record closes (D-85, rfc/container-passes.md §3.9): the
 * pass record's way out of the scope. It rides the scope's outbox like any event, so the outbox stream
 * carries it to the lake, which keeps it after the scope's own record (`_substrat_job_passes`, the
 * recent window K-70 asks each object to keep) is gone. The control plane's pass ledger reads it back
 * from there and prices it (`containerPassPriceOf`: its instance type and duration at list price, with
 * the markup in force), so it carries every fact a price needs.
 *
 * Written by the kernel (`KERNEL_AUTHORED`) in the transaction that closes the record: the commit or the
 * failure that ends the pass, or, for a pass whose container vanished, the claim of the pass that takes
 * its run over, or the subject erasure that settled its run (`lost`, ended at its last stamp). A copy
 * of a scope announces none for the records it carried: those passes are the source's. Only while the scope records passes
 * (`SUBSTRAT_PASS_RECORDS`): with the switch off no record opens, so none closes. The entity is the
 * pass (`job-pass`, its id).
 *
 * **Frozen at schemaVersion 1**: a field is never renamed, removed or retyped without a version bump.
 *
 * No field names a person: ids, the job's declaration, the placement, times and public host names. So
 * it is `piiClass: 'none'`, and a subject erasure has nothing in it to find (the run's start payload,
 * which may name one, is never copied here).
 */
export const JOB_PASS_ENDED = 'job.pass-ended';

/** The `entityType` of a `job.pass-ended` event: the pass record's own id is its `entityId`. */
export const JOB_PASS_ENTITY_TYPE = 'job-pass';

/**
 * The most hosts one pass's egress is kept for, one row each. Reads of further hosts are added to one
 * row under {@link JOB_PASS_EGRESS_OTHER_HOST}, so a pass that reads from thousands of hosts keeps a
 * bounded record and its bytes are all still counted.
 */
export const JOB_PASS_EGRESS_MAX_HOSTS = 100;
/** The host the reads past {@link JOB_PASS_EGRESS_MAX_HOSTS} are counted under. Never a real host name. */
export const JOB_PASS_EGRESS_OTHER_HOST = '*';

/** How a pass ended. `lost`: its container vanished, and it is counted to its last stamp. */
export const jobPassEndedOutcome = z.enum(['committed', 'failed', 'lost']);
export type JobPassEndedOutcome = z.infer<typeof jobPassEndedOutcome>;

/** The requests one pass's container made to one host through the one exit, and the bytes they carried. */
export const jobPassEgress = z.strictObject({
  /** The host name, or `*` for every host past the first hundred. */
  host: z.string().min(1),
  /** Requests judged, refused ones included. */
  requests: z.number().int().nonnegative(),
  /** Response body bytes carried to the container. */
  bytes: z.number().int().nonnegative(),
});
export type JobPassEgress = z.infer<typeof jobPassEgress>;

export const jobPassEndedPayload = z.strictObject({
  /** The pass record's id: one row per container pass. */
  passId: z.string().min(1),
  runId: z.string().min(1),
  /** The module that declared the job, the job's name and the run's instance: what the work was. */
  module: z.string().min(1),
  job: z.string().min(1),
  instance: z.string().min(1),
  /** The definition version the run started in; null for a run that records none. */
  definitionVersion: z.number().int().positive().nullable(),
  /** The app the scope's deployment serves, as that deployment names itself; null where the host does not know it. */
  app: z.string().min(1).nullable(),
  /** The version id of the deployment that wrote the event; null where none is bound. */
  version: z.string().min(1).nullable(),
  /** The curated runtime and the Cloudflare instance type the pass ran on: what a price per second is read by. */
  runtime: z.string().min(1),
  instanceType: z.string().min(1),
  /** When the record opened, before the container started. */
  startedAt: z.string().min(1),
  /** When it closed; for `lost`, the last moment the pass was known to run. */
  endedAt: z.string().min(1),
  /** `endedAt` less `startedAt`, whole milliseconds. */
  durationMs: z.number().int().nonnegative(),
  outcome: jobPassEndedOutcome,
  /** Per host, the largest first. Empty for a pass that reached nothing but its door. */
  egress: z.array(jobPassEgress).max(JOB_PASS_EGRESS_MAX_HOSTS + 1),
});
export type JobPassEndedPayload = z.infer<typeof jobPassEndedPayload>;

/**
 * §6 row 30: one record of a process run's step ledger, as the run's end ships it.
 *
 * A process run (Track C, the kernel's `process.ts`) keeps a step ledger in its scope: each step it
 * took as the person who started it, each approval with the person who answered it, and each
 * compensation with the person it acted for. When the run ends, the transaction that writes
 * `job.run-ended` writes one of these per record, just before it, so the ledger is readable where
 * the outbox goes (the lake, a trace read by the starting call's trace id) and not only in the scope.
 *
 * Who acted is in the envelope as well as here: the actor is the approver for an approval and the
 * module's system principal for a compensation, so a reader that is handed envelopes only (the
 * lake's) still sees it. A step's record is the kernel's: the step's own writes are already on the
 * outbox under the person whose door made them. The payload is classified `pseudonymous` with the named
 * person as the subject, so a subject erasure blanks it and the lake seals it under their key.
 *
 * Never the step's memo (what it returned), its error text, or a compensation's input: those are
 * the app's data, and a record of who acted does not need them.
 */
export const JOB_STEP_RECORDED = 'job.step-recorded';

const stepRecordBase = {
  runId: z.string().min(1),
  module: z.string().min(1),
  job: z.string().min(1),
  instance: z.string().min(1),
  /** The ledger row: the kernel's `:approval:<name>` / `:compensated:<step>`, or (a `step` record) the step's own name. */
  step: z.string().min(1),
  /** When the ledger row was last written. */
  recordedAt: z.string().min(1),
};

export const jobStepRecordedPayload = z.discriminatedUnion('kind', [
  z.strictObject({
    ...stepRecordBase,
    kind: z.literal('step'),
    /** The step's own name, as the job named it: `pass.step` has always admitted '', so a record does too. */
    step: z.string(),
    /**
     * The person who started the process. A step runs as them, or as the approver of the approval it
     * waited on: the ledger does not say which, and the step's own writes name their actor.
     */
    startedBy: z.string().min(1),
    /**
     * `completed`; `failed` (it threw, out of retries); `unknown` (not safe to repeat, and the pass
     * ended without knowing whether it took effect); `abandoned` (the starter said so).
     */
    outcome: z.enum(['completed', 'failed', 'unknown', 'abandoned']),
    attempts: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ...stepRecordBase,
    kind: z.literal('approval'),
    /** The approval, as the process declares it. */
    approval: z.string().min(1),
    /** The person who answered: the principal the approved step ran as. */
    by: z.string().min(1),
    approved: z.boolean(),
  }),
  z.strictObject({
    ...stepRecordBase,
    kind: z.literal('compensation'),
    /** The step it undid, by its own name ('' included, as `step` admits it). */
    of: z.string(),
    /** The operation it ran, as `system:<module>`. */
    operation: z.string().min(1),
    as: z.string().min(1),
    /** The person it acted for: the process's starter. */
    onBehalfOf: z.string().min(1),
  }),
  z.strictObject({
    ...stepRecordBase,
    kind: z.literal('omitted'),
    /**
     * How many records the run's end left out: it writes a bounded number (the kernel's
     * `JOB_STEP_RECORDS_MAX`), those naming a person first, and counts the rest here.
     */
    count: z.number().int().positive(),
  }),
]);
export type JobStepRecordedPayload = z.infer<typeof jobStepRecordedPayload>;

// ── D-85 (#3752): where a container-placed job's passes run ─────────────────────────────────
// In contracts, not the kernel, because `substrat push` (Apache-2.0) reads the same declaration.

/** Where a container-placed job's passes run, as its package declares it (`substrat.jobs`). */
export interface ContainerPlacement {
  /** A runtime the platform curates: `node24`, `node24-ffmpeg`. */
  readonly runtime: string;
  /** A Cloudflare instance type: `lite`, `standard-1` … `standard-4`. */
  readonly instance: string;
  /** How long one pass may run before the platform stops its container and fails the pass. */
  readonly passDeadlineMs: number;
  /** How a failed pass is retried: the kernel's `ExecutorRetryPolicy`. A package declares only `maxAttempts`. */
  readonly retry?: { readonly maxAttempts?: number; readonly baseDelayMs?: number; readonly maxDelayMs?: number };
  /**
   * D-86: whether the pass may read public addresses it was not told about (a feed, the files it links
   * to), and the most bytes one such read may carry. Absent: the container reaches nothing but its door.
   */
  readonly publicRead?: { readonly maxBytes: number };
  /**
   * #3823: how many of this job's passes may hold a container in one scope at a time. Absent: the
   * platform's `CONTAINER_PASS_CONCURRENCY_DEFAULT`. A pass with none free waits without an attempt
   * (`containerPassConcurrencyOf` is the count a host applies).
   */
  readonly maxConcurrent?: number;
}

/** The runtimes a container pass may name. Each is an image the platform builds and pins. */
export const CONTAINER_RUNTIMES = ['node24', 'node24-ffmpeg'] as const;
export type ContainerRuntime = (typeof CONTAINER_RUNTIMES)[number];

/** The instance types a container pass may name (Cloudflare's, for the `durable_object` policy). */
export const CONTAINER_INSTANCES = ['lite', 'standard-1', 'standard-2', 'standard-3', 'standard-4'] as const;

/** The longest a pass may be declared to run. A run of longer work is several passes, with a cursor. */
export const CONTAINER_PASS_DEADLINE_MAX_MS = 6 * 60 * 60_000;

/** The deadline a placement that names none gets. */
export const CONTAINER_PASS_DEADLINE_DEFAULT_MS = 30 * 60_000;

/**
 * #3823: how many of one job's passes run at once in one scope when its placement names no
 * `maxConcurrent`, so a 500-episode import starts five containers, not 500.
 */
export const CONTAINER_PASS_CONCURRENCY_DEFAULT = 5;

/** #3823: the most passes of one job a placement may declare to run at once in one scope. */
export const CONTAINER_PASS_CONCURRENCY_MAX = 50;

/**
 * #3823: the count of a job's passes that may hold a container in one scope at a time, from a
 * placement as a release carried it. One from before the field, or a malformed one, reads as the
 * default; one over the ceiling as the ceiling. `containerPlacementOf` refuses both at push.
 */
export function containerPassConcurrencyOf(placement: Pick<ContainerPlacement, 'maxConcurrent'>): number {
  const n = placement.maxConcurrent;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return CONTAINER_PASS_CONCURRENCY_DEFAULT;
  return Math.min(n, CONTAINER_PASS_CONCURRENCY_MAX);
}


/** Parse one placement as a package declares it; the message names what is wrong. */
export function containerPlacementOf(job: string, raw: unknown): ContainerPlacement {
  const where = `job '${job}'`;
  if (typeof raw !== 'object' || raw === null) throw new Error(`${where}: a placement is an object`);
  const r = raw as Record<string, unknown>;
  if (r.placement !== 'container') throw new Error(`${where}: placement must be 'container'`);
  if (typeof r.runtime !== 'string' || !(CONTAINER_RUNTIMES as readonly string[]).includes(r.runtime)) {
    throw new Error(`${where}: runtime must be one of ${CONTAINER_RUNTIMES.join(', ')}`);
  }
  const instance = r.instance ?? 'lite';
  if (typeof instance !== 'string' || !(CONTAINER_INSTANCES as readonly string[]).includes(instance)) {
    throw new Error(`${where}: instance must be one of ${CONTAINER_INSTANCES.join(', ')}`);
  }
  const deadline = r.passDeadline === undefined ? CONTAINER_PASS_DEADLINE_DEFAULT_MS : durationMs(r.passDeadline);
  if (deadline === null || deadline < 60_000 || deadline > CONTAINER_PASS_DEADLINE_MAX_MS) {
    throw new Error(`${where}: passDeadline is an ISO 8601 duration from PT1M to PT6H, such as 'PT30M'`);
  }
  const retry = r.maxAttempts === undefined ? undefined : Number(r.maxAttempts);
  if (retry !== undefined && (!Number.isSafeInteger(retry) || retry < 1 || retry > 20)) {
    throw new Error(`${where}: maxAttempts is an integer from 1 to 20`);
  }
  const publicRead = publicReadDeclarationOf(r.publicRead, where);
  const maxConcurrent = r.maxConcurrent;
  if (
    maxConcurrent !== undefined &&
    (typeof maxConcurrent !== 'number' || !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > CONTAINER_PASS_CONCURRENCY_MAX)
  ) {
    throw new Error(`${where}: maxConcurrent is an integer from 1 to ${CONTAINER_PASS_CONCURRENCY_MAX}`);
  }
  return {
    runtime: r.runtime,
    instance,
    passDeadlineMs: deadline,
    ...(retry !== undefined ? { retry: { maxAttempts: retry } } : {}),
    ...(publicRead ? { publicRead } : {}),
    ...(maxConcurrent !== undefined ? { maxConcurrent } : {}),
  };
}

/** `PT2H`, `PT30M`, `PT1H30M`, `PT90S` → milliseconds; null for anything else. */
function durationMs(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(raw);
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 1000;
}
