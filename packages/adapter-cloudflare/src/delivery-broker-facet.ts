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
 * - the staff comparison reads each scope's witness.
 *
 * Not carried, so off in a supervised broker: the telemetry dataset, the two lake streams (the counts'
 * and the delivery events') and the relay (#3469). Each is a binding the broker reads from its env as
 * an object; the facet's env holds none, so its broker opens without them, as a script that binds
 * none does today. The counts and delivery events are still kept in the facet, bounded.
 */
import {
  DeliveryFailure,
  lakeEventReceiver,
  liveIntentReceiver,
  type BrokerMessage,
  type BrokerTiming,
  type DeliveryPolicyInput,
  type EventLakeState,
  type IntentState,
  type WitnessReader,
} from '@substrat-run/kernel';
import { brokerClass, type DeliveryBrokerDOClass, type DeliveryBrokerOptions } from './delivery-broker-do.js';
import type { BrokerAsk, BrokerFacetEnv } from './broker-facet-seam.js';

/**
 * The broker class built for a facet, with `defineDeliveryBrokerDO`'s options over `BrokerFacetEnv`.
 * A receiver reaches the platform only through `env.platform()`, during a call.
 */
export function defineDeliveryBrokerFacet(options: DeliveryBrokerOptions<BrokerFacetEnv> = {}): DeliveryBrokerDOClass<BrokerFacetEnv> {
  return brokerClass(options, 'facet');
}

/** An ask's answer, or its failure thrown again as the delivery failure it was. */
export function unwrapAsk<T>(answer: BrokerAsk<T>): T {
  if (answer.ok) return answer.value;
  throw new DeliveryFailure(answer.message, {
    ...(answer.status !== undefined ? { status: answer.status } : {}),
    ...(answer.retryAfterMs !== undefined ? { retryAfterMs: answer.retryAfterMs } : {}),
    ...(answer.permanent !== undefined ? { permanent: answer.permanent } : {}),
  });
}

/**
 * The platform's delivery broker as a facet: `definePlatformDeliveryBrokerDO`'s recorder, live
 * receiver, lake receiver and witness, each reaching out through the supervisor. The overrides are a
 * fixture's levers (shorter waits, a policy that retries sooner); production passes none.
 */
export function definePlatformDeliveryBrokerFacet(
  overrides: {
    settleWaitsMs?: readonly number[];
    lakeSettleWaitsMs?: readonly number[];
    livePolicy?: DeliveryPolicyInput;
    timing?: Partial<BrokerTiming>;
    random?: () => number;
  } = {},
): DeliveryBrokerDOClass<BrokerFacetEnv> {
  return defineDeliveryBrokerFacet({
    shadow: true,
    ...(overrides.timing ? { timing: overrides.timing } : {}),
    ...(overrides.random ? { random: overrides.random } : {}),
    live: {
      receiver: (env) =>
        liveIntentReceiver({
          state: async (m: BrokerMessage) => (await env.platform().scopeState(m.scopeId, 'intentDeliveryState', m.id)) as IntentState,
          drive: async (m) => unwrapAsk(await env.platform().drain({ tenantId: m.tenantId, scopeId: m.scopeId })),
          ...(overrides.settleWaitsMs ? { settleWaitsMs: overrides.settleWaitsMs } : {}),
        }),
      ...(overrides.livePolicy ? { policy: overrides.livePolicy } : {}),
    },
    lakeEvents: {
      receiver: (env) =>
        lakeEventReceiver({
          state: async (m: BrokerMessage) => (await env.platform().scopeState(m.scopeId, 'eventLakeState', m.id)) as EventLakeState,
          ship: async (m) => unwrapAsk(await env.platform().ship({ tenantId: m.tenantId, scopeId: m.scopeId })),
          ...(overrides.lakeSettleWaitsMs ? { settleWaitsMs: overrides.lakeSettleWaitsMs } : {}),
        }),
    },
    witness: (env): WitnessReader => (scope, before, limit, since) =>
      env.platform().witness(scope.scopeId, scope.start, before, limit, ...(since === undefined ? [] : [since])),
  });
}
