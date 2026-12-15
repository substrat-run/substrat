import { z } from 'zod';

/**
 * An operation declared to wait (D-90, K-77 "It answers 200 or 202"): its HTTP route starts a
 * process and answers once the process has ended, or, when it has not ended within the wait, at
 * once with where to follow it.
 *
 * - **200** `{ outcome: 'done', result, run }`: `result` is what the operation itself returned when
 *   it started the process, and `run` the process run's final status (`done` or `failed`). `run` is
 *   `null` when the call started no process: a handler that had nothing to start. A replay of an
 *   earlier call (`Idempotency-Key`) follows the run that call started, so it answers as that call
 *   would now.
 * - **202** `{ outcome: 'accepted', handle, result }` with a `Location` header naming the run's
 *   status address (`runStatusPath`). `handle` is the run's id, and `result` the operation's own,
 *   committed already: a caller that follows the run still holds what the call returned.
 *
 * The outcomes are `commandAnswer`'s: `done` and `accepted` here, and a refusal is the
 * route's ordinary problem document.
 *
 * How long the route waits is the caller's, by RFC 7240's `Prefer` header
 * (`preferredWaitSeconds`): `wait=N` up to {@link WAIT_MAX_SECONDS}, `respond-async` for no wait,
 * and {@link WAIT_DEFAULT_SECONDS} when it says nothing.
 */

/** How long a route waits for a process when the caller says nothing, in seconds. */
export const WAIT_DEFAULT_SECONDS = 5;

/** The longest a caller may ask a route to wait (`Prefer: wait=N`), in seconds. */
export const WAIT_MAX_SECONDS = 25;

/**
 * How long the caller prefers to wait, in seconds, read off a `Prefer` header (RFC 7240 §4.1, §4.3).
 * `wait=N` wins and is held to `[0, WAIT_MAX_SECONDS]`; `respond-async` alone asks for no wait; any
 * other header, or none, waits the default. A `wait` that is not a whole number is ignored.
 */
export function preferredWaitSeconds(prefer: string | null | undefined): number {
  let async = false;
  let wait: number | undefined;
  for (const raw of (prefer ?? '').split(',')) {
    const [name, value] = raw.split(';')[0]!.split('=').map((s) => s.trim().toLowerCase());
    if (name === 'respond-async') async = true;
    else if (name === 'wait' && value !== undefined && /^\d{1,6}$/.test(value.replace(/^"|"$/g, ''))) {
      wait = Math.min(Number(value.replace(/^"|"$/g, '')), WAIT_MAX_SECONDS);
    }
  }
  return wait ?? (async ? 0 : WAIT_DEFAULT_SECONDS);
}

/** Where a process run's status is read, under the routes' base path (`/api` by default). */
export function runStatusPath(basePath: string, runId: string): string {
  return `${basePath}/runs/${encodeURIComponent(runId)}`;
}

/**
 * A process run as the person following it reads it (`GET {base}/runs/{runId}`): where it is, and
 * when it started and ended. Readable by the person who started it and by whoever holds the job's
 * start key on the entity the run holds (K-77 Q4); to anyone else the run does not exist.
 */
export const processRunStatus = z
  .object({
    id: z.string().min(1),
    job: z.string().min(1),
    status: z.enum(['running', 'done', 'failed']),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
  })
  .strict();
export type ProcessRunStatus = z.infer<typeof processRunStatus>;

/** The 200 of an operation declared to wait: its own result, and the run's final status. */
export const waitedAnswer = z
  .object({ outcome: z.literal('done'), result: z.unknown(), run: processRunStatus.nullable() })
  .strict();
export type WaitedAnswer = z.infer<typeof waitedAnswer>;

/** The 202 of an operation declared to wait: the run's id, followed at its status address, and the operation's own result. */
export const acceptedAnswer = z
  .object({ outcome: z.literal('accepted'), handle: z.string().min(1), result: z.unknown() })
  .strict();
export type AcceptedAnswer = z.infer<typeof acceptedAnswer>;
