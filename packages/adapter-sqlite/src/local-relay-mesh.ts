/**
 * The LOCAL relay mesh (K-74): every app served side by side on the pure host, each with its own
 * in-process broker relaying through the local relay router, and each subscribing app's declared
 * receiver policy applied by its OWN broker, as on a hosted one: an event relayed to it is taken into
 * its store under a subscription per import (`relay.imports`). DEV AND TEST ONLY, on the
 * terms of the router it composes (`local-relay-router.ts`): reached through
 * `@substrat-run/adapter-sqlite/vertical-broker`, constructed only by a harness. `substrat serve`
 * does not, since it runs each entry in workerd.
 *
 * `localRelayMesh(hosts, tenantId, options)` builds, for each app (keyed by registry slug, as the
 * router's hosts are):
 * - its broker, relaying through `routerFor(app)` over that host's own scope ends
 *   (`relayScopeEnds(host.relayScopeDoors(actor, requests))`), plugged into the router;
 * - its imports: what the app's registered modules import (`registeredImports`), each with the
 *   receiver policy it declares, read once, as a hosted broker reads its deployed version's. The hop
 *   between brokers goes under the relay's own policy (`options.relay.policy`) for every app.
 *
 * A scope's commits reach its app's broker through the host's own
 * `deliveryBroker` option, which a harness points at `mesh.brokers[app]`; or the harness hands off.
 */
import type { PlatformActorId } from '@substrat-run/contracts';
import { relayScopeEnds, type RelayImport, type RelayScopeDoors } from '@substrat-run/kernel';
import { InProcessDeliveryBroker, type InProcessDeliveryBrokerOptions } from './delivery-broker.js';
import type { SqliteScopeHost } from './index.js';
import { createLocalRelayRouter, type LocalRelayRouter } from './local-relay-router.js';

type RelayTerms = NonNullable<InProcessDeliveryBrokerOptions['relay']>;

export interface LocalRelayMeshOptions {
  /** The platform actor each host's relay doors act as. */
  actor: PlatformActorId;
  /** Per app, the host code that takes a relayed request (`relayScopeDoors`' `requests`). */
  requests?: Readonly<Record<string, RelayScopeDoors['requests']>>;
  /** What every broker is built with besides its relay: a clock, the timing, the jitter's draw. */
  broker?: Pick<InProcessDeliveryBrokerOptions, 'now' | 'timing' | 'random'>;
  /** The relay's own terms on every broker: its retries, the hop's policy, and the platform's policy for an import. */
  relay?: Pick<RelayTerms, 'retryMs' | 'policy' | 'importPolicy' | 'maxWaitMs' | 'retentionMs' | 'log'>;
}

export interface LocalRelayMesh {
  readonly router: LocalRelayRouter;
  /** Each app's broker, by slug. */
  readonly brokers: Readonly<Record<string, InProcessDeliveryBroker>>;
  /** Each app's imports as its broker was given them, with the receiver policy each declares. */
  readonly imports: Readonly<Record<string, readonly RelayImport[]>>;
  /** One delivery pass of every broker, in slug order. */
  deliverDue(): Promise<void>;
  close(): void;
}

export async function localRelayMesh(
  hosts: Readonly<Record<string, SqliteScopeHost>>,
  /** The tenant the harness serves. Kept for callers: an app's imports are its version's, in every tenant. */
  _tenantId: string,
  options: LocalRelayMeshOptions,
): Promise<LocalRelayMesh> {
  const router = createLocalRelayRouter(hosts);
  const apps = Object.keys(hosts).sort();
  const imports: Record<string, RelayImport[]> = {};
  for (const app of apps) {
    imports[app] = hosts[app]!.registeredImports().map((i) => ({ from: i.from, type: i.type, ...(i.delivery ? { delivery: i.delivery } : {}) }));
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
          imports: imports[app]!,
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
    imports,
    deliverDue: async () => {
      for (const app of apps) await brokers[app]!.deliverDue();
    },
    close,
  };
}
