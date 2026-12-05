/**
 * The LOCAL relay mesh (K-74): every app served side by side on the pure host, each with its own
 * in-process broker relaying through the local relay router, and each subscribing app's declared
 * receiver policy applied as that app's own subscription (`relay.edges`). DEV AND TEST ONLY, on the
 * terms of the router it composes (`local-relay-router.ts`): reached through
 * `@substrat-run/adapter-sqlite/vertical-broker`, constructed only by a harness. `substrat serve`
 * does not, since it runs each entry in workerd.
 *
 * `localRelayMesh(hosts, tenantId, options)` builds, for each app (keyed by registry slug, as the
 * router's hosts are):
 * - its broker, relaying through `routerFor(app)` over that host's own scope ends
 *   (`relayScopeEnds(host.relayScopeDoors(actor, requests))`), plugged into the router;
 * - its edges: for every type the app EXPORTS (`registeredExportTypes`), each app the router answers
 *   as subscribing in `tenantId`, with the receiver policy it declares. An app no edge covers (none,
 *   once the mesh is built) goes by the relay under `options.relay.policy`.
 *
 * Edges are read once, when the mesh is built (`relay-edges.ts`'s limit): build it after the tenant's
 * instances are provisioned. A scope's commits reach its app's broker through the host's own
 * `deliveryBroker` option, which a harness points at `mesh.brokers[app]`; or the harness hands off.
 */
import type { PlatformActorId } from '@substrat-run/contracts';
import { relayScopeEnds, type RelayScopeDoors } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, type InProcessDeliveryBrokerOptions } from './delivery-broker.js';
import type { SqliteScopeHost } from './index.js';
import { createLocalRelayRouter, type LocalRelayRouter } from './local-relay-router.js';
import type { RelayEdge } from './relay-edges.js';

type RelayTerms = NonNullable<InProcessDeliveryBrokerOptions['relay']>;

export interface LocalRelayMeshOptions {
  /** The platform actor each host's relay doors act as. */
  actor: PlatformActorId;
  /** Per app, the host code that takes a relayed request (`relayScopeDoors`' `requests`). */
  requests?: Readonly<Record<string, RelayScopeDoors['requests']>>;
  /** What every broker is built with besides its relay: a clock, the timing, the jitter's draw. */
  broker?: Pick<InProcessDeliveryBrokerOptions, 'now' | 'timing' | 'random'>;
  /** The relay's own terms on every broker: its retries, and its policy for an app no edge covers. */
  relay?: Pick<RelayTerms, 'retryMs' | 'policy' | 'maxWaitMs' | 'retentionMs' | 'log'>;
}

export interface LocalRelayMesh {
  readonly router: LocalRelayRouter;
  /** Each app's broker, by slug. */
  readonly brokers: Readonly<Record<string, InProcessDeliveryBroker>>;
  /** Each app's edges as built: the subscribing apps of each type it exports, with their policies. */
  readonly edges: Readonly<Record<string, readonly RelayEdge[]>>;
  /** One delivery pass of every broker, in slug order. */
  deliverDue(): Promise<void>;
  close(): void;
}

export async function localRelayMesh(
  hosts: Readonly<Record<string, SqliteScopeHost>>,
  tenantId: string,
  options: LocalRelayMeshOptions,
): Promise<LocalRelayMesh> {
  const router = createLocalRelayRouter(hosts);
  const apps = Object.keys(hosts).sort();
  const edges: Record<string, RelayEdge[]> = {};
  for (const app of apps) {
    const own: RelayEdge[] = [];
    for (const type of [...hosts[app]!.registeredExportTypes()].sort()) {
      for (const s of await router.routerFor(app).subscriptions({ tenantId, type })) {
        own.push({ app: s.app, type, ...(s.delivery ? { delivery: s.delivery } : {}) });
      }
    }
    edges[app] = own;
  }
  const brokers: Record<string, InProcessDeliveryBroker> = {};
  const close = () => {
    for (const b of Object.values(brokers)) b.close();
  };
  try {
    for (const app of apps) {
      const broker = new InProcessDeliveryBroker({
        ...options.broker,
        relay: {
          ...options.relay,
          router: router.routerFor(app),
          ...relayScopeEnds(hosts[app]!.relayScopeDoors(options.actor, options.requests?.[app])),
          edges: edges[app]!,
        },
      });
      brokers[app] = broker;
      router.attach(app, (envelope) => broker.acceptRelayed(envelope));
    }
  } catch (err) {
    close();
    throw err;
  }
  return {
    router,
    brokers,
    edges,
    deliverDue: async () => {
      for (const app of apps) await brokers[app]!.deliverDue();
    },
    close,
  };
}
