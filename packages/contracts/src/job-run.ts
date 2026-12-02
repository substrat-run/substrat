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
