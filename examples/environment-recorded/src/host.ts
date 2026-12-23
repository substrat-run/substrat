/**
 * The one declaration this app's host carries: the store connector's write-back events, registered for
 * ROUTING ONLY. A hosted app's scope holds no credential and makes no call, so the handler never runs;
 * the platform's drain takes the queued request and runs the connector's own dispatch.
 *
 * It is what `declareWooCommerceConnector` in `@substrat-run/connector-woocommerce` does. That package
 * is private until its first release, so a fixture installed from npm writes the declaration out.
 */
import { WOOCOMMERCE_ORDER_COMPLETE_REQUESTED } from './module.js';

/** The one verb of a host this declaration uses; a scope host's `registerConnector` is one. */
interface RoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: { provider?: string }): void;
}

export function configureHost(host: RoutingHost): void {
  host.registerConnector(
    WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
    WOOCOMMERCE_ORDER_COMPLETE_REQUESTED,
    async () => {
      throw new Error('this host registered the connector for routing only: the platform dispatches it');
    },
    { provider: 'woocommerce' },
  );
}
