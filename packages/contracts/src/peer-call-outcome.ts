import { z } from 'zod';
import { errorCode } from './errors.js';
import { entityRef } from './events.js';
import { platformRequestId, verticalSlug } from './ids.js';

// What became of a queued call to another app (D-90), written into the scope that asked: the
// `peer-invoke` intent's outcome event, so a consumer acts on it rather than polling the journal.

/** The other app ran the operation. Its answer is on the request: `peerInvokeAnswerOf`. */
export const PEER_CALL_DONE = 'peer-call.done';
/** The call will not run: refused by the platform or by the other app, or given up on. */
export const PEER_CALL_REFUSED = 'peer-call.refused';

/**
 * Which call, and how it ended. Neither the answer nor the sentence of a refusal is here: an answer can
 * hold personal data and an event outlives it, so both stay on the request's own row, which an erasure
 * reaches. Read them with `ctx.platformRequests` and `peerInvokeAnswerOf`.
 */
export const peerCallOutcomePayload = z
  .object({
    /** The id `ctx.requestPlatform` returned. */
    request: platformRequestId,
    vertical: verticalSlug,
    operation: z.string().min(1),
    attempts: z.number().int().positive(),
    /** The taxonomy code of a refusal, when one was given; `null` on `peer-call.done`. */
    code: errorCode.nullable(),
    /** The platform stopped retrying a call that never got an answer, rather than being refused. */
    gaveUp: z.boolean(),
  })
  .strict();
export type PeerCallOutcomePayload = z.infer<typeof peerCallOutcomePayload>;

/** The `peer-invoke` outcome events a settle may write (one arm of `platformOutcomeEvent`). */
export const peerCallOutcomeEvent = z
  .object({ type: z.enum([PEER_CALL_DONE, PEER_CALL_REFUSED]), entity: entityRef, payload: peerCallOutcomePayload })
  .strict();
export type PeerCallOutcomeEvent = z.infer<typeof peerCallOutcomeEvent>;
