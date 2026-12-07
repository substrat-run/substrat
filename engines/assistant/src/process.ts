/**
 * HOST code, separate from the in-scope engine: the approved tool call as a Track C process
 * (`packages/kernel/src/process.ts`). `resolveApproval` starts the run when a person approves a gated
 * call; a host that runs approved calls registers this handler for it, once, with its deployed version:
 *
 *   host.registerJob(assistantManifest.id, APPROVED_CALL_JOB, assistantToolCallJob({ version }));
 *
 * The run holds the entity the call's operation addresses from the approval on, so nobody else writes
 * it in between. Its one step makes three moves, each an invoke keyed to the run, so a step replayed
 * after a crash is answered from what was recorded rather than run again:
 *
 *   1. **claim**, as the engine's system principal (`pass.systemScope()`, `assistant:run`): take the
 *      thread's run lease under the run's id, and claim the call with what its request stored. The
 *      digest is recomputed with this host's version, so a call approved under another deploy, or
 *      after its expiry, runs nothing;
 *   2. **run** the call's operation as the person who approved it (`pass.scope()`): their door, their
 *      own `ctx.check`, and the only writer the hold lets through;
 *   3. **record** what happened on the thread — `tool-output`, or `tool-error` when the operation
 *      refused — and give the lease back.
 *
 * Before the step the kernel checks again that the approver still holds `assistant:use` and that the
 * hold has not lapsed. Either failing fails the run before anything is claimed: the call stays
 * `approved`, and its approval expires unused.
 *
 * What it does not do, so an absence reads as intent: finish the turn. The host's next run continues
 * it once the outcome is on the record, and must not rest the turn before then (`appendEvents` refuses
 * an event on a rested turn; the step would retry until the run fails). A transient failure after the
 * claim (`internal`, `unavailable`, `rate_limited`) retries the step; one that exhausts its retries
 * leaves the call `executing`, which is the record saying it is not known whether it ran.
 */
import { errorCodeOf, type ErrorCode } from '@substrat-run/contracts';
import type { AssistantStreamBody } from '@substrat-run/contracts/assistant-stream';
import type { JobHandler, ScopeStub } from '@substrat-run/kernel';
import { approvedCallPayload, deployedVersion, type ClaimedApproved } from './shapes.js';

/** A failure worth another attempt; any other refusal is the operation's answer, and is recorded. */
const TRANSIENT: ReadonlySet<ErrorCode | undefined> = new Set<ErrorCode | undefined>([undefined, 'internal', 'unavailable', 'rate_limited']);
/** `tool-error`'s `message` bound in the stream protocol. */
const MESSAGE_MAX = 2000;

/** What the step answers: whether the operation ran. Stored as the step's memo. */
export interface ApprovedCallOutcome {
  ran: boolean;
}

/** The handler for `APPROVED_CALL_JOB`, for a host deployed as `version` (the version requests are made under). */
export function assistantToolCallJob(options: { version: string }): JobHandler {
  const version = deployedVersion.parse(options.version);
  return async (pass) => {
    const { threadId, callId } = approvedCallPayload.parse(pass.payload);
    const runId = pass.run.id;
    const key = (move: string) => ({ idempotencyKey: `${runId}:${move}` });
    await pass.step('call', async (): Promise<ApprovedCallOutcome> => {
      const engine = await pass.systemScope();
      await engine.invoke('assistant/acquire-run', { threadId, runId });
      const claimed = await engine.invoke<ClaimedApproved>('assistant/claim-approved', { threadId, runId, callId, version }, key('claim'));
      const outcome = await run(await pass.scope(), claimed, callId, key('run'));
      const append = (event: AssistantStreamBody, move: string) =>
        engine.invoke('assistant/append-events', { threadId, runId, events: [event] }, key(move));
      try {
        await append(outcome, 'record');
      } catch (err) {
        // An output over the event bound stays with the operation that produced it.
        if (outcome.t !== 'tool-output' || errorCodeOf(err) !== 'validation_failed') throw err;
        await append(errorEvent(claimed, callId, 'the result is too large to keep in the thread; read it from the operation'), 'record-error');
      }
      await engine.invoke('assistant/release-run', { threadId, runId });
      return { ran: outcome.t === 'tool-output' };
    });
    return { done: true };
  };
}

/** Run the approved operation as the approver; their refusal is an outcome, not a failure. */
async function run(
  approver: ScopeStub,
  claimed: ClaimedApproved,
  callId: string,
  options: { idempotencyKey: string },
): Promise<AssistantStreamBody> {
  try {
    const output = await approver.invoke(claimed.operation, claimed.input, options);
    return { t: 'tool-output', callId, tool: claimed.tool, ...(output === undefined ? {} : { output }) } as AssistantStreamBody;
  } catch (err) {
    if (TRANSIENT.has(errorCodeOf(err))) throw err;
    return errorEvent(claimed, callId, (err as Error).message ?? String(err));
  }
}

function errorEvent(claimed: ClaimedApproved, callId: string, message: string): AssistantStreamBody {
  return { t: 'tool-error', callId, tool: claimed.tool, message: message.slice(0, MESSAGE_MAX) } as AssistantStreamBody;
}
