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
