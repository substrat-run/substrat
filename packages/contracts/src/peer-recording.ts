/**
 * Recorded peer calls for an environment with no pair (D-83's second position, #3530).
 *
 * An edge between two apps is bound per environment: a named environment's call reaches the same
 * environment of the app it calls, and nothing but production calls production. An environment whose
 * target app has no environment of its name has no pair, and its calls are answered from recorded
 * ones, which is the lean of one-model-for-shipped-code.md §7.10. This is that recording: per
 * (tenant, app, environment, target app), the operations the environment's calls may make and the
 * result each one answers.
 *
 * A recording is a fixture a person gives one environment, the way connections of its own are
 * (`setEnvironmentEffects`). It is never production's answer and never reaches production: a call no
 * recorded entry matches is refused, with no fall-back to any instance of the target app.
 *
 * **Scrubbed, always.** A recorded result is the target app's data. A recording is only accepted
 * `scrubbed: true`, as {@link scrubPeerRecording} writes it. A result takes the scrub connector
 * recordings take (`scrubJsonValue`). An input is matched, so it takes `digestScrubJsonValue`: what
 * that scrub would redact becomes a digest of the original rather than one constant, and a live input
 * is digested the same way before it is matched. Two recorded inputs that differed in a redacted field
 * (`{ key: 'a' }` and `{ key: 'b' }`, two e-mail addresses) still differ, and a live input answers
 * only with its own entry's result. The scrub cannot know which other strings are a person's data,
 * and a digest hides a secret but not a guessable value such as an e-mail address: read the scrubbed
 * file before giving it.
 *
 * **Matched exactly.** A call is answered by the first entry whose operation is the call's and whose
 * input is the call's, compared as canonical JSON (`canonicalJson`: object keys sorted, an absent
 * input equal to `null`). Nothing is pattern-matched or generated. A recorded input holding a value
 * passed to the scrub as one of `secrets` matches only a live input holding the same value, which the
 * router does not know to digest: such a call is refused, never answered with another entry's result.
 */
import { z } from 'zod';
import { digestScrubJsonValue, scrubJsonValue, type ScrubOptions } from './dev-recording.js';
import { canonicalJson } from './idempotency.js';

/** The most calls one recording holds. */
export const PEER_RECORDING_CALLS_MAX = 256;
/** The most bytes one recording holds, as compact JSON: it rides in the directory row and on every call's answer. */
export const PEER_RECORDING_BYTES_MAX = 64 * 1024;
/** The most target apps one environment holds a recording for. */
export const PEER_RECORDINGS_PER_ENVIRONMENT_MAX = 16;

/** One recorded call: the operation, the input it was called with (absent: none), and the result it answered. */
export const recordedPeerCall = z
  .object({
    operation: z.string().min(1).max(200),
    input: z.unknown().optional(),
    result: z.unknown(),
  })
  .strict();
export type RecordedPeerCall = z.infer<typeof recordedPeerCall>;

export const peerRecording = z
  .object({
    version: z.literal(1),
    /** True only on what {@link scrubPeerRecording} wrote. An environment refuses a recording that is not. */
    scrubbed: z.boolean(),
    calls: z.array(recordedPeerCall).max(PEER_RECORDING_CALLS_MAX),
  })
  .strict()
  .refine((r) => new TextEncoder().encode(JSON.stringify(r)).byteLength <= PEER_RECORDING_BYTES_MAX, {
    message: `a peer recording holds at most ${PEER_RECORDING_BYTES_MAX} bytes as JSON`,
  });
export type PeerRecording = z.infer<typeof peerRecording>;

/**
 * A copy of `recording` with every input digest-scrubbed and every result scrubbed, marked `scrubbed`.
 * Scrubbing a scrubbed recording again changes nothing. See the module note for its limits.
 */
export async function scrubPeerRecording(recording: PeerRecording, options: ScrubOptions = {}): Promise<PeerRecording> {
  return {
    version: 1,
    scrubbed: true,
    calls: await Promise.all(
      recording.calls.map(async (call) => ({
        operation: call.operation,
        ...(call.input === undefined ? {} : { input: await digestScrubJsonValue(call.input, options) }),
        result: scrubJsonValue(call.result, options),
      })),
    ),
  };
}

/** What a recording answers one call with: the recorded result, or that it holds no such call. */
export type PeerRecordedAnswer = { recorded: true; result: unknown } | { recorded: false };

/**
 * Answer one call from a recording: the first entry with the call's operation and, compared as
 * canonical JSON after the digest scrub the recording's inputs took, the call's input. `{ recorded: false }`
 * when none matches, which the caller refuses: there is nothing behind a recording to fall back to.
 */
export async function answerFromPeerRecording(recording: PeerRecording, operation: string, input: unknown): Promise<PeerRecordedAnswer> {
  const key = canonicalJson(await digestScrubJsonValue(input ?? null));
  for (const call of recording.calls) {
    if (call.operation === operation && canonicalJson(call.input ?? null) === key) return { recorded: true, result: call.result };
  }
  return { recorded: false };
}

/**
 * `PUT /verticals/:slug/environments/:name/peer-recordings/:target`: answer the environment's calls to
 * `target` from `recording` while that app has no environment of its name. `DELETE` on the same path
 * takes it away.
 */
export const setEnvironmentPeerRecordingBody = z.object({ recording: peerRecording });
export type SetEnvironmentPeerRecordingBody = z.infer<typeof setEnvironmentPeerRecordingBody>;
