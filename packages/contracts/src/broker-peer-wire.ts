/**
 * D-90 (target architecture §5): the hosted transport between the platform's delivery broker and the
 * control plane for ONE queued peer call.
 *
 * The broker's peer receiver (`peerIntentReceiver` in the kernel) runs in the app's script, beside the
 * scope; the platform's delivery of the call (`brokerPeerDelivery` in control-plane-api: the drain's own
 * step, its authority re-check and its call keyed by the intent id) runs in the control plane. The broker
 * asks over the same door the scope's wake and the broker's other asks use (`SCOPE_PROMPT_PATH`), naming
 * only the scope and the intent ({@link BrokerPeerAsk}); the control plane reads the intent from the
 * scope itself, as its drain does, and answers what the drain would settle ({@link brokerPeerAnswer}).
 * The broker settles it in the scope with the drain's compare-and-set. Nothing on this wire is trusted
 * for authority: the body only names, and the answer only says what to journal.
 *
 * The answer is read strictly: anything that is not a well-formed answer under `peer` (a control plane
 * from before this wire, which answers a drain report, a declined ask, a malformed body) is the drain's
 * (`{ owned: false }`), so a broker never settles from a guess.
 */
import { z } from 'zod';
import { platformOutcomeEvent } from './email-intent.js';
import { instant, platformRequestId, scopeId, tenantId } from './ids.js';
import { platformRequestFailure, platformRequestStatus } from './platform-request.js';

/** The ask the broker sends on `SCOPE_PROMPT_PATH`. `platformRequests` and `events` are false: it drains nothing. */
export const brokerPeerAsk = z.object({
  tenantId,
  scopeId,
  platformRequests: z.literal(false),
  events: z.literal(false),
  broker: z.literal(true),
  /** The one queued peer call to deliver: the intent's id, which is also its message id at the broker. */
  peerIntent: platformRequestId,
});
export type BrokerPeerAsk = z.infer<typeof brokerPeerAsk>;

/** What the drain would settle, as the scope's settle takes it. */
export const brokerPeerSettle = z.object({
  status: platformRequestStatus,
  result: z.unknown().optional(),
  lastError: z.string().nullable().optional(),
  failure: platformRequestFailure.nullable().optional(),
  event: platformOutcomeEvent.nullable().optional(),
});

/**
 * The control plane's answer, under `peer` in its reply: settle it (and, with `follow`, keep following the
 * process it started), ask again later because that process is still running (`running`) or because the
 * call is held (`deferred`, with `until` when the hold's end is known), or leave it to the drain because
 * the platform does not deliver this scope's peer calls on the broker (`owned: false`). Read strictly: a
 * broker from before `running` or `until` reads either as the drain's, which runs it as it always has.
 */
export const brokerPeerAnswer = z.union([
  z.object({ settle: brokerPeerSettle, follow: z.literal(true).optional() }).strict(),
  z.object({ running: z.literal(true) }).strict(),
  z.object({ deferred: z.literal(true), reason: z.string(), until: instant.optional() }).strict(),
  z.object({ owned: z.literal(false) }).strict(),
]);
export type BrokerPeerAnswer = z.infer<typeof brokerPeerAnswer>;

/** The control plane's reply read strictly: a well-formed `peer` answer, or the drain's. */
export function brokerPeerAnswerOf(reply: unknown): BrokerPeerAnswer {
  const peer = typeof reply === 'object' && reply !== null ? (reply as { peer?: unknown }).peer : undefined;
  const parsed = brokerPeerAnswer.safeParse(peer);
  return parsed.success ? parsed.data : { owned: false };
}
