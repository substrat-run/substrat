import type { ConnectorDispatchPayload, DomainEvent } from '@substrat-run/contracts';

/**
 * #3676: what `routeExecutorEventToPlatform` answers when the delivery it was asked to route is no
 * longer due in the scope's journal — another pass acting on the same due read routed it first, or
 * it was dead-lettered, or it is waiting out a backoff. Nothing was written. Not an attempt, and not
 * a full room either (`null`): the caller's pass carries on with the next delivery.
 *
 * A literal rather than an object so it crosses the RPC as itself. A platform request id is a ulid,
 * so it can never read as one. A coordinator older than this answer counts it as routed, which
 * over-counts its report and writes nothing twice.
 */
export const EXECUTOR_ROUTE_NOT_DUE = 'not-due';
export type ExecutorRouteNotDue = typeof EXECUTOR_ROUTE_NOT_DUE;

/**
 * The payload of one routed connector delivery, as the CP-less host stores it. The event's payload is
 * written out as null when the outbox row has none (a subject erasure that landed before the route):
 * JSON drops an undefined key, and the drain's `connectorDispatchPayload` refuses an envelope without it.
 */
export function connectorRoutePayload(executorId: string, event: DomainEvent): string {
  return JSON.stringify({ executorId, event: { ...event, payload: event.payload ?? null } } satisfies ConnectorDispatchPayload);
}
