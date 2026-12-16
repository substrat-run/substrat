/**
 * The `connector:<provider>` platform-request handler for an outside connector (#2614,
 * outside-connectors.md §3): a routed event delivered to the release its connection selects, through
 * the release's own script, never through code compiled into the platform.
 *
 * - **The release is stamped on the delivery.** Its first attempt writes the release the connection
 *   selects on the delivery (`callOutsideConnector`'s `delivery`), and every retry runs that release,
 *   so a connection moved meanwhile does not move a delivery in flight. A normal revoke of the release
 *   is refused until the delivery settles; this handler settles it once its outcome is final: done, a
 *   refusal no retry changes, or the drain's last attempt.
 * - **The call carries no credential, no configuration and no state.** The release uses its connection's
 *   credential by reference through the relay, and a dispatch that answers state writes is refused,
 *   since this slice hands it none to write over. A release that keeps a dispatch ledger keeps it with
 *   its provider until carried state is offered to outside releases.
 * - **Production's only.** An environment given connections of its own is refused, as a first-party
 *   provider's dispatch is: the tenant's connection is production's.
 */
import { connectorDispatchPayload, type ConnectorScriptCallRequest, type PlatformActorId } from '@substrat-run/contracts';
import { INERT_SCOPE_REASON, type ScopeHost } from '@substrat-run/kernel';
import { ConnectorCallFailed, attributeFailure, terminalFailureNote } from './failure-attribution.js';
import { callOutsideConnector, type OutsideConnectorReleaseBytes, type OutsideConnectorTransport } from './outside-connectors.js';
import { ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL, MAX_PLATFORM_REQUEST_ATTEMPTS, type PlatformRequestHandler } from './platform-drain.js';
import { isTerminalDispatchFailure } from './provider-error.js';

export interface OutsideConnectorDispatchDeps {
  host: ScopeHost;
  /** The platform actor the connection is read as. */
  actor: PlatformActorId;
  bytes: OutsideConnectorReleaseBytes;
  /** The transport for one connection's calls: the release's script, the relay told which connection. */
  transport: (target: { tenantId: string; vertical: string; connectionId: string }) => OutsideConnectorTransport;
  /** The drain's attempt ceiling, when it is not the default: the attempt that reaches it settles the stamp. */
  maxAttempts?: number;
  /** Tests shorten the start's lease. */
  leaseMs?: number;
}

/** The key a delivery's stamp is kept under: the intent, which is unique within its scope. */
export const outsideConnectorDeliveryKey = (tenantId: string, scopeId: string, requestId: string): string => `${tenantId}/${scopeId}/${requestId}`;

export function outsideConnectorDispatchHandler(provider: string, deps: OutsideConnectorDispatchDeps): PlatformRequestHandler {
  const deliver: PlatformRequestHandler = async (ctx, request) => {
    const payload = connectorDispatchPayload.parse(request.payload);
    if (payload.event.tenantId !== ctx.tenantId || payload.event.scopeId !== ctx.scopeId) {
      return {
        status: 'failed',
        error: `routed event ${payload.event.id} is stamped (${payload.event.tenantId}, ${payload.event.scopeId}), which is not the drained scope (${ctx.tenantId}, ${ctx.scopeId})`,
      };
    }
    const reach = ctx.connections ?? 'all';
    if (reach !== 'all') {
      return {
        status: 'failed',
        error: reach === 'own' ? ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL : INERT_SCOPE_REASON,
        failure: { origin: 'platform', code: 'precondition_failed', permission: null },
      };
    }
    const admin = deps.host.admin;
    const live = await admin.listConnections(deps.actor, { tenantId: ctx.tenantId, vertical: ctx.vertical, provider, ownerScopeId: null });
    // Thrown: the drain retries, as it does a first-party delivery whose connection is not made yet.
    if (live.length === 0) throw new Error(`tenant ${ctx.tenantId} has no live ${provider} connection for ${ctx.vertical} yet`);
    if (live.length > 1) {
      return {
        status: 'failed',
        error: `tenant ${ctx.tenantId} holds ${live.length} live ${provider} connections for ${ctx.vertical}, and a routed event names no account`,
        failure: { origin: 'platform', code: 'precondition_failed', permission: null },
      };
    }
    const connection = live[0]!;
    if (!connection.releaseDigest) throw new Error(`connection ${connection.id} of outside connector '${provider}' selects no release yet`);
    const call: ConnectorScriptCallRequest = {
      role: 'dispatch',
      provider,
      connection: {
        id: connection.id,
        tenantId: ctx.tenantId,
        vertical: ctx.vertical,
        provider,
        externalAccountRef: connection.externalAccountRef ?? null,
        expiresAt: connection.expiresAt ?? null,
        secret: {},
      },
      scopeId: ctx.scopeId,
      binding: null,
      event: payload.event,
      state: [],
    } as ConnectorScriptCallRequest;
    const answer = await callOutsideConnector({
      admin,
      actor: deps.actor,
      bytes: deps.bytes,
      provider,
      digest: connection.releaseDigest,
      call,
      transport: deps.transport({ tenantId: ctx.tenantId, vertical: ctx.vertical, connectionId: connection.id }),
      delivery: { key: outsideConnectorDeliveryKey(ctx.tenantId, ctx.scopeId, request.id), tenantId: ctx.tenantId },
      ...(deps.leaseMs === undefined ? {} : { leaseMs: deps.leaseMs }),
    });
    if (!answer.ok) throw new ConnectorCallFailed(answer);
    if (answer.state.length > 0) {
      return {
        status: 'failed',
        error: `outside connector '${provider}' answered state writes to a dispatch handed no state, which it may not write`,
        failure: { origin: 'platform', code: 'precondition_failed', permission: null },
      };
    }
    return { status: 'done', result: { eventId: payload.event.id } };
  };

  // The stamp is settled wherever the outcome is final, so no ending leaves it behind to refuse a revoke:
  // every answer done or failed (a retry may reach a refusal after an earlier attempt stamped), a
  // terminal throw, and the drain's last attempt.
  return async (ctx, request) => {
    const key = outsideConnectorDeliveryKey(ctx.tenantId, ctx.scopeId, request.id);
    // Best effort: the call's own outcome decides a retry, never the bookkeeping about its hold. A
    // settle that fails after the release accepted the event must not have the drain deliver it again;
    // the stamp it leaves holds only a normal revoke, and only until it ages out.
    const settle = async () => {
      try {
        await deps.host.admin.settleOutsideConnectorDelivery?.(key);
      } catch {
        // left behind: see above
      }
    };
    const last = request.attempts + 1 >= (deps.maxAttempts ?? MAX_PLATFORM_REQUEST_ATTEMPTS);
    try {
      const outcome = await deliver(ctx, request);
      if (outcome.status === 'done' || outcome.status === 'failed') await settle();
      return outcome;
    } catch (e) {
      if (isTerminalDispatchFailure(e)) {
        await settle();
        const failure = attributeFailure(e);
        return { status: 'failed', error: `${e instanceof Error ? e.message : String(e)} — ${terminalFailureNote(failure, provider)}`, failure };
      }
      // The drain gives up after this attempt, so the stamp holds nothing any more.
      if (last) await settle();
      throw e;
    }
  };
}
