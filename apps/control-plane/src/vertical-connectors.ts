import { isVerticalConnectorProvider, type PlatformActorId } from '@substrat-run/contracts';
import {
  resolveVerticalConnectorTarget,
  verticalConnectorBinder,
  verticalConnectorReadsOf,
  type VerticalConnectorDeps,
} from '@substrat-run/control-plane-api';
import type { ConnectionBinder } from '@substrat-run/kernel';
import type { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import type { ConnectorScriptCallsBinding } from './connector-scripts.js';

/**
 * The control plane's half of a vertical-defined connector (docs/architecture/vertical-connectors.md
 * §6.3, §6.4): the transport that takes a call to the target `resolveVerticalConnectorTarget`
 * decides from this directory's and registry's reads.
 */

/**
 * The router's `ConnectorCalls` entrypoint, structurally — the router dispatches the call into
 * the target deployment under its `outbound` hosts, which a `dispatch.get(ref)` from here cannot.
 */
export interface ConnectorCallsBinding extends ConnectorScriptCallsBinding {
  call(target: unknown, request: unknown): Promise<{ status: number; body: unknown }>;
}

/**
 * The deps every vertical-defined connector role runs on, with its reads made as `actor`.
 *
 * `VERTICAL_CONNECTOR_FAILURE_FACTS=1` (#3377, unset in every environment): a routed event is settled
 * by the HTTP status the vertical's failed answer carries, a non-retryable 4xx final as a first-party
 * dispatch's is, with who refused never taken from the vertical (`verticalFailureOf`). Unset, a
 * failure that is not a refusal is retried, as before.
 */
export function verticalConnectorDepsFor(
  env: { CONNECTOR_CALLS?: ConnectorCallsBinding; VERTICAL_CONNECTOR_FAILURE_FACTS?: string },
  host: CloudflareScopeHost,
  actor: PlatformActorId,
): VerticalConnectorDeps {
  const reads = verticalConnectorReadsOf(host, actor);
  return {
    host,
    actor,
    ...(env.VERTICAL_CONNECTOR_FAILURE_FACTS === '1' ? { failureFacts: true } : {}),
    now: () => new Date().toISOString(),
    resolve: (input) => resolveVerticalConnectorTarget(reads, input),
    call: async (target, request) => {
      if (!env.CONNECTOR_CALLS) throw new Error('this control plane has no CONNECTOR_CALLS binding');
      return env.CONNECTOR_CALLS.call(target, request);
    },
  };
}

/**
 * The `binderFor` every connection-landings read takes: a vertical-defined provider's bindings are
 * its own (vertical-connectors.md §6.1), and every other provider's binder comes from the
 * first-party registry instead. One function, so the sweep and the relay doors cannot disagree on
 * which connections are found bound.
 */
export function verticalConnectorBinderFor(
  env: { CONNECTOR_CALLS?: ConnectorCallsBinding },
  host: CloudflareScopeHost,
  actor: PlatformActorId,
): (connection: { provider: string }) => ConnectionBinder | undefined {
  return (connection) => (isVerticalConnectorProvider(connection.provider) ? verticalConnectorBinder(verticalConnectorDepsFor(env, host, actor)) : undefined);
}
