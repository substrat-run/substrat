/**
 * Track B (broker RFC §6.2, #3466): the delivery broker as a facet. App-side of the seam: this is
 * what a supervised broker's bundle exports, loaded inert by `defineDeliveryBrokerSupervisorDO`
 * through the Worker Loader with an empty env and no network, into an isolate named for its
 * `(release, tenant, app, environment)`.
 *
 * Switched: nothing on `main` exports it from a deployed script, so every broker still runs as its
 * own object (`defineDeliveryBrokerDO`, or the class the uploader supplies).
 *
 * The broker's store, its retries, pauses, ordering and dead letter run in the facet unchanged, over
 * the facet's own SQLite. What a broker reaches outside itself, the platform's receivers reach
 * through the supervisor's handle (`BrokerPlatformHandle`), passed with each call:
 *
 * - the live receiver (A5) reads an intent's state from its scope and asks the control plane to drain
 *   it, as `definePlatformDeliveryBrokerDO`'s does from the script's env;
 * - the lake receiver (A6) reads an event's state and asks the control plane to ship it;
 * - the peer receiver (D-90) names a queued peer call to the supervisor, which reads, delivers and settles
 *   it, and hands one that is not the broker's to the live receiver;
 * - the telemetry dataset and the two lake streams, the counts' and the delivery events' (#3474,
 *   #3472): each one the supervisor's script binds, it names in the facet's env (`BROKER_CARRIED_KEY`),
 *   and the broker hands what it would have written to the handle. Points are held through the call
 *   and handed on at its end; a ship resolves once the supervisor's stream has the rows, as one
 *   straight to the stream does. What the supervisor does not bind is off, as in a script binding none.
 *
 * - the relay (#3469): where the supervisor carries it, the broker opens with one whose router and
 *   scope ends are calls on the handle, which the supervisor answers with its script's relay binding
 *   and the app's own host over its scopes, pinned to the broker's tenant. The imports the version
 *   declares are a constant of the facet's entry, as the uploader's var is a script's. Not carried,
 *   the broker opens without one, as a script that binds no relay does.
 */
import {
  DeliveryFailure,
  type BrokerPoint,
  type BrokerStateReport,
  type BrokerTelemetrySink,
  lakeEventReceiver,
  liveIntentReceiver,
  type BrokerMessage,
  type BrokerTiming,
  type DeliveryPolicyInput,
  type EventLakeState,
  type IntentState,
} from '@substrat-run/kernel';
import { brokerClass, type DeliveryBrokerDOClass, type DeliveryBrokerOptions } from './delivery-broker-do.js';
import { brokerMoveFacet } from './broker-move.js';
import { brokerCarriedOf, type BrokerAsk, type BrokerFacetEnv, type BrokerPlatformHandle as Handle } from './broker-facet-seam.js';

/** #3469: the relay a facet's broker runs with where its supervisor carries one, every end a call on the handle. */
function handleRelay(env: BrokerFacetEnv) {
  return {
    router: {
      subscribers: async (input: Parameters<Handle['relaySubscribers']>[0]) =>
        unwrapAsk(await env.platform().relaySubscribers(input)),
      forward: async (tenantId: string, handoff: Parameters<Handle['relayForward']>[1]) =>
        unwrapAsk(await env.platform().relayForward(tenantId, handoff)),
    },
    exports: {
      exportOne: async (input: Parameters<Handle['relayExportOne']>[0]) =>
        unwrapAsk(await env.platform().relayExportOne(input)),
    },
    local: {
      deliver: async (envelope: Parameters<Handle['relayDeliver']>[0]) => {
        unwrapAsk(await env.platform().relayDeliver(envelope));
      },
    },
    resume: {
      resume: async (input: Parameters<Handle['relayResume']>[0]) => {
        unwrapAsk(await env.platform().relayResume(input));
      },
    },
  };
}

/**
 * The broker class built for a facet, with `defineDeliveryBrokerDO`'s options over `BrokerFacetEnv`.
 * A receiver reaches the platform only through `env.platform()`, during a call.
 */
export function defineDeliveryBrokerFacet(options: DeliveryBrokerOptions<BrokerFacetEnv> = {}): DeliveryBrokerFacetClass {
  const Facet = brokerClass(options, 'facet');
  return Object.assign(Facet, {
    // `this`: the class the bundle exports, which may be one a fixture made from it.
    importing(this: DeliveryBrokerDOClass<BrokerFacetEnv>) {
      return brokerMoveFacet(this);
    },
  });
}

/** The facet's class, and step B's other class over the same database: an end of a move, never a broker. */
export type DeliveryBrokerFacetClass = DeliveryBrokerDOClass<BrokerFacetEnv> & {
  /** What the entry of a facet loaded for one attempt exports in this class's place (`brokerFacetEntrySource`). */
  importing(): ReturnType<typeof brokerMoveFacet>;
};

/** An ask's answer, or its failure thrown again as the delivery failure it was. */
export function unwrapAsk<T>(answer: BrokerAsk<T>): T {
  if (answer.ok) return answer.value;
  throw new DeliveryFailure(answer.message, {
    ...(answer.status !== undefined ? { status: answer.status } : {}),
    ...(answer.retryAfterMs !== undefined ? { retryAfterMs: answer.retryAfterMs } : {}),
    ...(answer.permanent !== undefined ? { permanent: answer.permanent } : {}),
    ...(answer.waitMs !== undefined ? { waitMs: answer.waitMs } : {}),
  });
}

/**
 * #3474: a facet broker's telemetry, held until the call ends and then handed to the supervisor in one
 * batch (`flush`), so a pass is one hop rather than one per point.
 */
export function handleTelemetrySink(env: BrokerFacetEnv): BrokerTelemetrySink & { flush(): Promise<void> } {
  let held: (BrokerPoint | BrokerStateReport)[] = [];
  return {
    point: (p) => void held.push(p),
    state: (r) => void held.push(r),
    flush: async () => {
      if (held.length === 0) return;
      const batch = held;
      held = [];
      await env.platform().telemetry(batch);
    },
  };
}

/**
 * The platform's delivery broker as a facet: `definePlatformDeliveryBrokerDO`'s live, peer and
 * lake receivers, each reaching out through the supervisor. The overrides are a
 * fixture's levers (shorter waits, a policy that retries sooner); production passes none.
 */
export function definePlatformDeliveryBrokerFacet(
  overrides: {
    settleWaitsMs?: readonly number[];
    lakeSettleWaitsMs?: readonly number[];
    livePolicy?: DeliveryPolicyInput;
    timing?: Partial<BrokerTiming>;
    random?: () => number;
    now?: () => number;
  } = {},
): DeliveryBrokerFacetClass {
  const live = (env: BrokerFacetEnv) =>
    liveIntentReceiver({
      state: async (m: BrokerMessage) => (await env.platform().scopeState(m.scopeId, 'intentDeliveryState', m.id)) as IntentState,
      drive: async (m) => unwrapAsk(await env.platform().drain({ tenantId: m.tenantId, scopeId: m.scopeId, id: m.id, type: m.type })),
      ...(overrides.settleWaitsMs ? { settleWaitsMs: overrides.settleWaitsMs } : {}),
    });
  return defineDeliveryBrokerFacet({
    ...(overrides.timing ? { timing: overrides.timing } : {}),
    ...(overrides.random ? { random: overrides.random } : {}),
    ...(overrides.now ? { now: overrides.now } : {}),
    // What the supervisor carries (#3474, #3472), through its handle; the rest is off.
    telemetry: (env) => (brokerCarriedOf(env).has('telemetry') ? handleTelemetrySink(env) : null),
    lake: (env) => (brokerCarriedOf(env).has('counts') ? { ship: (rows) => env.platform().shipCounts(rows) } : null),
    deliveryLake: (env) =>
      brokerCarriedOf(env).has('delivery-events') ? { ship: (records) => env.platform().shipDeliveryEvents(records) } : null,
    live: {
      receiver: live,
      ...(overrides.livePolicy ? { policy: overrides.livePolicy } : {}),
    },
    // D-90 (§5): owed only what a scope hands off live with `peer`, as the object form's is.
    peer: {
      receiver: (env) => ({
        deliver: async (m) => {
          const answer = unwrapAsk(await env.platform().peerCall({ tenantId: m.tenantId, scopeId: m.scopeId, id: m.id }));
          if (answer === 'not-owned') await live(env).deliver(m);
        },
      }),
    },
    lakeEvents: {
      receiver: (env) =>
        lakeEventReceiver({
          state: async (m: BrokerMessage) => (await env.platform().scopeState(m.scopeId, 'eventLakeState', m.id)) as EventLakeState,
          ship: async (m) => unwrapAsk(await env.platform().ship({ tenantId: m.tenantId, scopeId: m.scopeId })),
          ...(overrides.lakeSettleWaitsMs ? { settleWaitsMs: overrides.lakeSettleWaitsMs } : {}),
        }),
    },
    relay: (env) => (brokerCarriedOf(env).has('relay') ? handleRelay(env) : null),
  });
}
