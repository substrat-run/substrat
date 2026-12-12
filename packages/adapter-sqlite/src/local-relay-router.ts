/**
 * The LOCAL relay router (K-74, #3469): what the router is to two apps' brokers on the hosted path,
 * for apps served side by side on the pure host. DEV AND TEST ONLY, on the same terms as the local
 * peer broker beside it (`vertical-broker.ts`): it takes `SqliteScopeHost`s, which no Workers bundle
 * can carry, and it is reached only through `@substrat-run/adapter-sqlite/vertical-broker`, whose
 * worker conditions resolve to nothing and which boundary-lint R9 keeps to tests and node harnesses.
 *
 * **Off unless wired.** Nothing constructs it. A harness that wants relaying gives each app's
 * `InProcessDeliveryBroker` a `relay` whose `router` is `routerFor(app)`, with that host's own scope
 * ends (`relayScopeEnds(host.relayScopeDoors(actor))`), and attaches the broker's `acceptRelayed`.
 * `substrat serve` does not.
 *
 * **What it keeps identical to the router** (`apps/router`'s `carryRelay` and the supervisor's
 * `subscribers`):
 * - The calling app is the one the router was made for (`routerFor(app)`), never an argument, as the
 *   router names it from its binding.
 * - A message's scope is held to a live primary instance of that app in the tenant of a live tenant
 *   (`assertLiveCaller`, the local peer broker's gate), and the receiving instance is resolved by the
 *   kernel's one rule (`resolvePeerInstanceFrom`). What cannot be carried is a final refusal, as the
 *   router answers it; an app served with no broker is `no-broker`.
 * - The envelope's caller lines are written here from what was checked, never taken from the message.
 * - `subscriptions` answers in the shape the hosted answer gives (`relaySubscriber`: `{ app,
 *   delivery? }`): each co-served app with a live primary instance in the tenant that imports the type
 *   from the calling app, with the receiver policy it declares. It reads the policy from the app's
 *   registered modules (`registeredImports`), where the hosted answer reads the pushed manifest's
 *   `importDelivery`; both come from the same `events.consumes[].delivery`. The kernel's `subscribers`
 *   seam takes the apps and the types each imports: a broker does not apply a declared policy yet.
 *
 * **What it does not do.** Honour a peer binding: the local peer broker keeps those in its own memory,
 * so a tenant running two instances of the receiving app is refused here, as an unbound hosted relay
 * is. Name a tenant beyond the one the message's scope is in, or reach a preview.
 */
import {
  relayEnvelope,
  scopeId as scopeIdOf,
  tenantId as tenantIdOf,
  type ReceiverDelivery,
  type RelayAnswer,
  type RelayEnvelope,
} from '@substrat-run/contracts';
import { isPrimaryScope, resolvePeerInstanceFrom, type RelayRouter } from '@substrat-run/kernel';
import type { SqliteScopeHost } from './index.js';
import { assertLiveCaller, LOCAL_BROKER_ACTOR } from './vertical-broker.js';

/** One app that subscribes, in the hosted answer's shape (`relaySubscriber`, without `unreadable`: a local app's modules are read, not a stored manifest). */
export interface LocalRelaySubscriber {
  app: string;
  delivery?: ReceiverDelivery;
}

export interface LocalRelayRouter {
  /** The router one app's broker relays through. Its caller is `app`, and nothing it is passed changes that. */
  routerFor(app: string): RelayRouter & {
    /** Each subscribing app with its declared receiver policy: the hosted `subscribers` answer, locally. */
    subscriptions(input: { tenantId: string; type: string }): Promise<LocalRelaySubscriber[]>;
  };
  /** Plug an app's broker in (`acceptRelayed`), or `null`: the app is served with no broker. */
  attach(app: string, accept: ((envelope: RelayEnvelope) => Promise<RelayAnswer>) | null): void;
}

const refused = (message: string): RelayAnswer => ({ outcome: 'refused', reason: 'forbidden', message });
const codeOf = (err: unknown): unknown => (err as { code?: unknown } | null)?.code;

/** The relay router over co-served pure hosts, keyed by registry slug as `createLocalVerticalBroker`'s hosts are. */
export function createLocalRelayRouter(hosts: Readonly<Record<string, SqliteScopeHost>>): LocalRelayRouter {
  const hostOf = (app: string): SqliteScopeHost | undefined =>
    Object.prototype.hasOwnProperty.call(hosts, app) ? hosts[app] : undefined;
  const accepts = new Map<string, ((envelope: RelayEnvelope) => Promise<RelayAnswer>) | null>();
  const liveIn = async (host: SqliteScopeHost, tenantId: string, app: string) =>
    (await host.admin.listScopes(LOCAL_BROKER_ACTOR, { tenantId: tenantIdOf.parse(tenantId), vertical: app })).filter(
      (s) => s.status === 'active' && isPrimaryScope(s),
    );

  return {
    attach: (app, accept) => void accepts.set(app, accept),
    routerFor(app) {
      const subscriptions = async ({ tenantId, type }: { tenantId: string; type: string }): Promise<LocalRelaySubscriber[]> => {
        const out: LocalRelaySubscriber[] = [];
        for (const name of Object.keys(hosts).sort()) {
          if (name === app) continue;
          const host = hostOf(name)!;
          // Local apps register under their bare slug, so the names match exactly (#2252).
          const edge = host.registeredImports().find((r) => r.from === app && r.type === type);
          if (!edge || (await liveIn(host, tenantId, name)).length === 0) continue;
          out.push({ app: name, ...(edge.delivery ? { delivery: edge.delivery } : {}) });
        }
        return out;
      };
      return {
        subscriptions,
        subscribers: async (input) =>
          (await subscriptions(input)).map((s) => ({
            app: s.app,
            types: hostOf(s.app)!.registeredImports().filter((r) => r.from === app).map((r) => r.type),
          })),
        forward: async (rawTenantId, handoff) => {
          const tenantId = tenantIdOf.parse(rawTenantId);
          const scopeId = scopeIdOf.parse(handoff.message.scopeId);
          try {
            await assertLiveCaller(hostOf(app), { vertical: app, tenantId, scopeId });
          } catch (err) {
            if (codeOf(err) === 'forbidden') return refused((err as Error).message);
            throw err;
          }
          const targetHost = hostOf(handoff.to);
          if (!targetHost) return refused(`app '${handoff.to}' is not installed in this tenant`);
          const resolution = resolvePeerInstanceFrom(
            await targetHost.admin.listScopes(LOCAL_BROKER_ACTOR, { tenantId, vertical: handoff.to }),
            { id: tenantId, slug: null },
            handoff.to,
            null,
            false,
          );
          if (resolution.outcome === 'not-installed') return refused(`app '${handoff.to}' is not installed in this tenant`);
          if (resolution.outcome === 'ambiguous') {
            return refused(`this tenant runs ${resolution.count} instances of '${handoff.to}' — a relay cannot pick one`);
          }
          // No binding is passed, so `bound-unavailable` cannot come back; the narrowing says so.
          if (resolution.outcome !== 'resolved') return refused(`app '${handoff.to}' cannot be reached`);
          const accept = accepts.get(handoff.to);
          if (!accept) return { outcome: 'no-broker' };
          // K-66's lines, written from what was checked above, as the router writes them.
          return accept(
            relayEnvelope.parse({
              tenantId,
              caller: { app, scopeId, actor: 'app' },
              target: { app: handoff.to, scopeId: resolution.instance.scopeId },
              message: handoff.message,
            }),
          );
        },
      };
    },
  };
}
