/**
 * D-90 (target architecture §5): the platform's delivery of ONE queued peer call, for the broker's peer
 * receiver (`peerIntentReceiver` in the kernel, `PeerIntentReceiverDeps.deliver`).
 *
 * The drain runs a scope's pending intents and, for each, the shared step `runIntentStep`: the gates every
 * intent passes, then the `peer-invoke` handler, which re-checks the caller's authority at delivery (a live
 * install of an active tenant, the target declared in `substrat.calls` of the version that queued it, the
 * target resolved, the target's door admitting the caller) and calls the target keyed by the intent's id.
 * This runs the same step for one intent the broker hands it, with the same handler and the same options,
 * and answers what the drain would settle. Nothing here settles: the receiver settles in the scope with the
 * same compare-and-set the drain's settle uses, so whichever path lands first writes the one outcome.
 *
 * What stays the drain's, so the answer hands the delivery back (`owned: false`): a scope the directory
 * does not have, or does not put on the broker (`contextOf` answers null).
 *
 * **A held call waits at the broker** (`deferred`), nothing spent: a scope or tenant that is held (#1713),
 * or a team paused at its allowance (D-88), whose answer says when the pause ends (`until`). **A row that
 * did not decode** runs the same step, which refuses it exactly as the drain does.
 *
 * **A call that starts a process** (K-77) stays the broker's. Its first delivery is settled pending with
 * the run to follow (`follow`); each later one runs the same step, whose handler reads the run where it
 * runs and settles what it came to, or, while it is still running, answers `running` (the step's
 * `deferred` on a call that carries a run to follow), and the broker asks again after its wait.
 *
 * **Who delivered it is on the receipt.** The step runs with `deliveryPath: 'broker'`, which the peer
 * handler writes into a delivered call's result, beside the drain's own `broker-kick` and `drain`; the
 * readiness read counts it per kind, so the switch is judged on which path ran each call.
 *
 * Off by default: nothing tells a hosted scope to hand its peer calls to the broker yet (step 2), and the
 * pure host's broker takes this only when a host wires it.
 */
import type { ConnectionReach, PlatformRequestEntry, ScopeId, TenantId } from '@substrat-run/contracts';
import { isUndecodablePlatformRequest, PEER_INVOKE_KIND, peerProcessFollow } from '@substrat-run/contracts';
import { isPrimaryScope, lifecycleRefusal, type BrokerMessage, type PeerIntentAnswer } from '@substrat-run/kernel';
import {
  peerInvokeHandler,
  runIntentStep,
  type PeerInvokeDeps,
  type PlatformDrainContext,
  type PlatformDrainOptions,
} from './platform-drain.js';

export interface BrokerPeerDeliveryDeps extends PeerInvokeDeps {
  /**
   * The scope's drain context, read from the directory as the drain reads it (its record, its tenant, the
   * version it runs, its connection reach). Null: the platform does not deliver this scope's peer calls on
   * the broker (unknown scope, or put back on the drain), and the receiver hands the delivery to the drain.
   */
  contextOf(tenantId: TenantId, scopeId: ScopeId): Promise<PlatformDrainContext | null>;
  /** The drain's own options for the scope: the pause, the ops-failure sink, the ceiling. */
  options?: (ctx: PlatformDrainContext) => PlatformDrainOptions | undefined;
}

/** The platform's half of the broker's peer receiver: one queued peer call, delivered or handed back. */
export function brokerPeerDelivery(
  deps: BrokerPeerDeliveryDeps,
  // Only the message's scope is read, so the control plane's ask, which carries the scope and the intent
  // and nothing else, is a caller as much as the kernel's receiver is.
): (message: Pick<BrokerMessage, 'tenantId' | 'scopeId'>, request: PlatformRequestEntry) => Promise<PeerIntentAnswer> {
  const handler = peerInvokeHandler(deps);
  return async (message, request) => {
    // A row that did not decode runs the step below, which refuses it; any other kind is never the broker's.
    const undecoded = isUndecodablePlatformRequest(request) || request.decodeError !== undefined;
    if (!undecoded && request.kind !== PEER_INVOKE_KIND) return { owned: false };
    const ctx = await deps.contextOf(message.tenantId as TenantId, message.scopeId as ScopeId);
    if (ctx === null) return { owned: false };
    const held = lifecycleRefusal(ctx.lifecycle);
    if (held !== null) return { deferred: true, reason: held };
    const primary = isPrimaryScope(ctx.scope);
    const reach: ConnectionReach = primary ? 'all' : ctx.reach === 'own' ? 'own' : 'none';
    const step = await runIntentStep(
      // The broker's own delivery, whatever the context says of the drain's trigger.
      { ...ctx, connections: reach, deliveryPath: 'broker' },
      request,
      // One intent, not a listing: there is nothing before it this pass to wait on.
      { primary, reach, unsettledBefore: [] },
      { [PEER_INVOKE_KIND]: handler },
      deps.options?.(ctx),
    );
    if (step.step === 'paused') return { deferred: true, reason: `the team's background work is paused until ${step.pausedUntil}`, until: step.pausedUntil };
    if (step.step === 'deferred') {
      // A call following the process it started: the run is still going, so the broker asks again later.
      if (!undecoded && peerProcessFollow.safeParse(request.result).success) return { running: true };
      return { deferred: true, reason: 'the call waits this attempt' };
    }
    return { settle: step.settle, ...(step.acceptedProcess ? { follow: true as const } : {}) };
  };
}
