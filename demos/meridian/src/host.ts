/**
 * What Meridian adds to its host, after its modules are registered: the module
 * `substrat.entry.host` names, which the generated entry calls inside `hostFor`. So every route,
 * the sweeper and the platform surface build the same host.
 *
 * #574 phase 3: the SAME registration the node self-host makes (`seed.ts`), but on this
 * control-plane-less host the handler never runs. Registering it is what tells the host which
 * events are connector deliveries, so the drain routes each one onto the platform-requests surface
 * as a `connector:scrive` intent, and the platform (which holds the directory, the sealed
 * credential and the egress) dispatches it. `baseUrl`/`callbackUrl` are absent on purpose: they
 * are the dispatching host's concern, which is why this is `declare…` and not `register…` with an
 * empty options bag (#990).
 */
import { declareScriveConnector } from '@substrat-run/connector-scrive';

/** The host as the connector needs it; the entry hands its `CloudflareScopeHost`. */
type Host = Parameters<typeof declareScriveConnector>[0];

export function configureHost(host: Host): void {
  declareScriveConnector(host);
}
