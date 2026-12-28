/**
 * D-90's queue on the broker (K-74, target-architecture §3 and §5): a queued peer call (`peer-invoke`)
 * delivered by the broker itself, rather than by asking the platform's drain to run the scope.
 *
 * Today a live scope's intents are all owed the live receiver (`liveIntentReceiver`), which asks the
 * platform to drain the whole scope and waits for the intent to settle there. Under a mode with `peer`
 * (`HandOffOptions.peer`, off by default), a `peer-invoke` intent is owed this receiver instead
 * (`receiversFor`), and the broker carries it through one attempt at a time. The subscription is
 * `explicit`: a message handed off with no mode, or one the broker cannot read, is never owed it, so
 * with the switch off nothing reaches it and every message is owed what it was before. Each attempt:
 *
 *   1. **read** the intent in its scope. Not pending (settled, absent): another driver took it, and
 *      the delivery is done.
 *   2. **deliver** it through the seam the host gives (`PeerIntentReceiverDeps.deliver`). The seam is
 *      the platform's, never the app's: it re-checks the caller's authority at delivery (the caller is a
 *      live install of an active tenant, it declares the target, the target resolves, the target's door
 *      admits it) and makes the call keyed by the intent's id, exactly as the drain's delivery does, and
 *      answers what the drain would settle: done with the result, refused with a code, or still pending.
 *   3. **settle** the answer in the scope (`settlePlatformRequest`): one compare-and-set on `pending`,
 *      which writes `peer-call.done` or `peer-call.refused` in the same transaction, only when it moves
 *      the row.
 *
 * **At most one effect per intent, through a crash at any step and a cut-over either way.** The intent's
 * id is the idempotency key at the target's door on both paths, so a call made again (after a crash
 * between the call and the settle, or by the drain and the broker both) reaches the target's recorded
 * answer and runs nothing twice; and the settle is a compare-and-set, so only one outcome and one outcome
 * event are written, whichever path lands first. A crash before the call leaves the intent pending, and
 * the broker's retry makes it; a crash after the settle leaves it settled, and the retry finds it so.
 *
 * **Order is the drain's.** The broker's pass attempts due deliveries one at a time, oldest first, and a
 * scope's intents are handed off in id order, so queued calls go in the order they were committed; a
 * failed one waits for its retry without holding the rest, as on the drain (D-90's Q4: unordered by
 * default).
 *
 * **A call that starts a process** (K-77, K-81) is the broker's to follow too. The first delivery answers
 * accepted with the run to follow (`follow`): it is settled pending, and the broker keeps it and asks
 * again after {@link PEER_FOLLOW_WAIT_MS}. Each later delivery reads the run where it runs, as the drain's
 * own follow does, and answers what it came to (done, refused) or that it is still running (`running`),
 * which waits again. A wait spends no attempt and leaves the receiver's pace alone (`DeliveryFailure`'s
 * `waitMs`), so a process may run as long as it may hold, and the platform's own limit on following it
 * ends the call refused rather than the broker's attempts.
 *
 * **The way back** (`owned: false`, `deferred`): where the seam cannot deliver (no transport on this host,
 * the platform no longer has this scope's peer calls on the broker) or the call is held (a paused team, a
 * held scope or tenant), the delivery is handed to `fallback`,
 * the live receiver, so the drain runs it as before. A delivery keeps the receiver it was owed when it
 * was accepted, so a switch flipped with calls in flight never strands one.
 */
import type { PlatformRequest, PlatformRequestEntry } from '@substrat-run/contracts';
import { isUndecodablePlatformRequest, PEER_INVOKE_KIND } from '@substrat-run/contracts';
import type { BrokerMessage, DeliveryReceiver } from './delivery-broker.js';
import { DeliveryFailure, type DeliveryPolicyInput } from './delivery-policy.js';
import type { PlatformRequestSettle } from './email-intent.js';

export { PEER_RECEIVER } from './broker-modes.js';

/** What the platform's delivery of one queued peer call answered. */
export type PeerIntentAnswer =
  /**
   * What the drain would settle: `done`, `failed` (refused, or given up), or `pending` (try again).
   * `follow`: the target accepted a process and the call is pending on its run (K-77); settled, the
   * broker keeps it and asks again after its wait.
   */
  | { settle: PlatformRequestSettle; follow?: true }
  /** The process the call started is still running: nothing to settle, asked again after the wait. */
  | { running: true }
  /** Held: the scope or tenant, or the team's background work (D-88). Nothing is settled; the fallback takes it. */
  | { deferred: true; reason: string }
  /** This host cannot deliver it, or the platform has it back on the drain: the fallback takes it. */
  | { owned: false };

export interface PeerIntentReceiverDeps {
  /** The intent as its scope holds it, when it is still pending; null when it is settled or absent. */
  read(message: BrokerMessage): Promise<PlatformRequestEntry | null>;
  /** The platform's delivery of one queued peer call (the seam above). A throw is a failure, retried. */
  deliver(message: BrokerMessage, request: PlatformRequest): Promise<PeerIntentAnswer>;
  /** Journal the answer in the intent's scope: a compare-and-set on `pending`, with its outcome event. */
  settle(message: BrokerMessage, settle: PlatformRequestSettle): Promise<void>;
  /** The live receiver: where a delivery this host cannot make goes, so the drain runs it. */
  fallback: DeliveryReceiver;
  /** How long a call following its process waits before it is asked again; {@link PEER_FOLLOW_WAIT_MS} unless a test says. */
  followWaitMs?: number;
}

/**
 * How long a queued peer call following the process it started waits between reads of the run. A
 * process steps on its own alarms, so a minute keeps the answer close behind it without a read per step.
 * A wait holds back nothing else only because peer calls are unordered (`PEER_DELIVERY_POLICY` sets no
 * `ordered`): were they ordered, a call following a long run would hold its whole lane until it ended.
 */
export const PEER_FOLLOW_WAIT_MS = 60_000;

/**
 * The peer subscription's policy. More attempts than the platform's ceiling of settled passes (100,
 * `MAX_PLATFORM_REQUEST_ATTEMPTS`), so a call that keeps failing is given up at the scope, journaled
 * refused with its `peer-call.refused` (`gaveUp`), before the broker dead-letters it; a dead letter here
 * means the scope itself could not be reached.
 */
export const PEER_DELIVERY_POLICY: DeliveryPolicyInput = { attempts: 120 };

/** The broker's own delivery of a scope's queued peer calls (`PEER_RECEIVER`). */
export function peerIntentReceiver(deps: PeerIntentReceiverDeps): DeliveryReceiver {
  return {
    deliver: async (m) => {
      // Only a peer call is ever owed here (`receiversFor`); anything else is the drain's.
      if (m.kind !== 'intent' || m.type !== PEER_INVOKE_KIND) return deps.fallback.deliver(m);
      const request = await deps.read(m);
      if (request === null) return;
      // A row that did not decode is the drain's to refuse, as it refuses every such row.
      if (isUndecodablePlatformRequest(request) || request.decodeError !== undefined) return deps.fallback.deliver(m);
      const answer = await deps.deliver(m, request);
      if ('owned' in answer) return deps.fallback.deliver(m);
      // Held (a paused team, a held scope or tenant): the drain's, which leaves it waiting without spending
      // an attempt and runs it once the hold lifts. Never a failure here: that would spend the broker's
      // attempts on a long hold and count toward the pause of the receiver every scope's calls share.
      if ('deferred' in answer) return deps.fallback.deliver(m);
      const followWaitMs = deps.followWaitMs ?? PEER_FOLLOW_WAIT_MS;
      if ('running' in answer) throw new DeliveryFailure(`peer call ${m.id} follows a process still running`, { waitMs: followWaitMs });
      await deps.settle(m, answer.settle);
      if (answer.follow === true && answer.settle.status === 'pending') {
        throw new DeliveryFailure(`peer call ${m.id} started a process, followed from here`, { waitMs: followWaitMs });
      }
      if (answer.settle.status === 'pending') {
        throw new DeliveryFailure(`peer call ${m.id} is still pending: ${answer.settle.lastError ?? 'no answer yet'}`, { status: 503 });
      }
    },
  };
}
