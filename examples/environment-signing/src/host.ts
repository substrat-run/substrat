/**
 * The one declaration this app's host carries: Scrive's signing events, registered for ROUTING ONLY. A hosted
 * app's scope holds no credential and makes no call, so the handler never runs; the platform's drain takes
 * the queued request and runs the connector's own dispatch (`declareScriveConnector` does the same, and runs
 * the real handler where a host is also the connector's).
 */
import { scriveRegistrations } from '@substrat-run/connector-scrive';

/** The one verb of a host this declaration uses; a scope host's `registerConnector` is one. */
interface RoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: { provider?: string }): void;
}

export function configureHost(host: RoutingHost): void {
  for (const r of scriveRegistrations()) {
    host.registerConnector(
      r.id,
      r.eventType,
      async () => {
        throw new Error('this host registered the connector for routing only: the platform dispatches it');
      },
      { provider: r.provider },
    );
  }
}
