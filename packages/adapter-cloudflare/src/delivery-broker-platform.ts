/**
 * K-74, A5 (#3471): the delivery broker as the platform runs it in a pushed vertical's script.
 *
 * The uploader supplies a class named `PLATFORM_BROKER_CLASS` and binds it as
 * `SUBSTRAT_DELIVERY_BROKER` (`supplied-delivery-broker.ts`, re-exported from the platform's entry),
 * the way it supplies the scope sweeper. That class is a few hundred bytes: it forwards every call
 * to the broker this file defines, which `defineScopeDO` registers under
 * `PLATFORM_DELIVERY_BROKER_KEY` when the vertical's module loads. So the broker is always the one
 * built from the same kernel as the scopes that hand off to it, and a bundle on a kernel from
 * before this registers none: its scopes never hand off either.
 *
 * Wired here, from the script's own env:
 *
 * - the recorder (`shadow`), always: a message handed off in shadow goes nowhere else;
 * - the live receiver for intents (`liveIntentReceiver`): it reads the intent's state from its scope
 *   (`intentDeliveryState`, an object in this script's `SCOPE` namespace) and asks the control plane
 *   to drain that scope (`/internal/drain-scope` with `broker: true`, the platform secret the upload
 *   injects), as the scope's own wake asks; the drain engine runs the intent, as it always has;
 * - the lake receiver (A6, #3472): it reads whether an event is in the lake from its scope
 *   (`eventLakeState`) and asks the control plane to ship that scope's events (`/internal/drain-scope`
 *   with `events`, `broker` and `lake`); the control plane's drain runner ships them, sealed, as it
 *   always has, and stamps each one shipped;
 * - the comparison's witness: each scope's own rows (`deliveryWitness`), read at comparison time;
 * - the relay (#3491), only where the uploader bound the relay's hosted transport
 *   (`SUPERVISOR_RELAY_BINDING`, which the control plane's `SUPERVISOR_RELAY_SERVICE` turns on, unset
 *   everywhere): its router is that binding (`supervisorRelayRouter`), and its scope ends are the
 *   app's own host's doors over this script's scopes (`relayScopeEnds`), the export read, the pushed
 *   import and the system door a request's outcome resumes through. Unbound, the broker relays
 *   nothing and answers a relayed message `no-broker`, as it always has. Bound while the router still
 *   holds every call (RFC §6.4), each relay hop fails and is retried, and nothing crosses. Which
 *   messages are owed to the relay is unchanged: a scope handing off under a mode owes it nothing
 *   (`receiversFor`), so production's events still cross by #1705's sweep alone.
 */
import {
  DeliveryFailure,
  relayScopeEnds,
  lakeEventReceiver,
  liveIntentReceiver,
  type BrokerMessage,
  type DeliveryWitness,
  type DriveAnswer,
  type EventLakeState,
  type HandoffMarks,
  type IntentState,
  type LakeShipAnswer,
  type BrokerRelayOptions,
  type ModuleRegistration,
  type WitnessReader,
} from '@substrat-run/kernel';
import { PLATFORM_DELIVERY_BROKER_KEY, SUPERVISOR_RELAY_BINDING } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { defineDeliveryBrokerDO, type DeliveryBrokerDOClass } from './delivery-broker-do.js';
// A runtime cycle (host.ts reaches scope-do.ts, which registers this broker): safe because the host
// is only constructed inside a broker's constructor, never while the modules are evaluated.
import { CloudflareScopeHost } from './host.js';
import { supervisorRelayRouter, type SupervisorRelayBinding } from './supervisor-relay-router.js';
import { lakeWriterBound, shipLakeFromScript, type LakeWriterEnv } from './lake-writer.js';
import { servingScopeStub } from './scope-facet-move.js';

/** What the platform's broker reads from the script's env. */
export interface PlatformBrokerEnv extends LakeWriterEnv {
  /** The vertical's scopes, as its scope host names them (`SCOPE.idFromName(scopeId)`). */
  SCOPE?: DurableObjectNamespace;
  CONTROL_PLANE_URL?: string;
  PLATFORM_SECRET?: string;
  /**
   * #3491: the relay's hosted transport, a service binding to the router's `SupervisorRelayCalls`
   * that the uploader gives a script carrying this broker, only with the control plane's
   * `SUPERVISOR_RELAY_SERVICE` set. Its name is contracts' `SUPERVISOR_RELAY_BINDING`.
   */
  SUBSTRAT_BROKER_RELAY?: SupervisorRelayBinding;
}

/**
 * What the broker's relay reaches the app's scopes through: the modules the script's `defineScopeDO`
 * registered and the permissions it was given, so the host the relay's ends run on is the app's own.
 */
export interface PlatformBrokerRelayHost {
  readonly modules: readonly ModuleRegistration[];
  readonly permissions?: ConstructorParameters<typeof CloudflareScopeHost>[0]['permissions'];
}

/**
 * The relay a platform broker runs with, or none: only with the transport bound, the app's modules
 * known and its scopes reachable. Its ends are the CP-less host's doors over this script's `SCOPE`,
 * the same doors the app's own peer and relay routes go through, so what crosses is decided where it
 * is decided for a pulled batch. No host code takes a request here, so a request another app sends
 * this one is not taken and its requester's deadline ends the wait.
 */
export function platformBrokerRelay(
  env: PlatformBrokerEnv,
  host: PlatformBrokerRelayHost | undefined,
): Pick<BrokerRelayOptions, 'router' | 'exports' | 'local' | 'resume'> | null {
  const binding = (env as Record<string, unknown>)[SUPERVISOR_RELAY_BINDING] as SupervisorRelayBinding | undefined;
  if (!binding || !host || !env.SCOPE) return null;
  const scopes = new CloudflareScopeHost({
    scope: env.SCOPE,
    ...(env.SCOPE_SUPERVISED ? { supervisedScope: env.SCOPE_SUPERVISED } : {}),
    ...(host.permissions ? { permissions: host.permissions } : {}),
  });
  for (const registration of host.modules) scopes.registerModule(registration);
  return { router: supervisorRelayRouter(binding), ...relayScopeEnds(scopes.relayScopeDoors()) };
}

/** The scope's half of A5, over RPC (`ScopeDO.deliveryWitness`, `ScopeDO.intentDeliveryState`). */
export interface ScopeDeliveryRpc {
  deliveryWitness(after: HandoffMarks, before: string, limit: number, since?: string): Promise<DeliveryWitness[]>;
  intentDeliveryState(id: string): Promise<IntentState>;
  /** A6 (#3472): whether one event is in the lake yet (`ScopeDO.eventLakeState`). */
  eventLakeState(id: string): Promise<EventLakeState>;
}

function scopeOf(env: PlatformBrokerEnv, scopeId: string): ScopeDeliveryRpc {
  const ns = env.SCOPE;
  if (!ns) throw new Error('the platform delivery broker reaches scopes through the SCOPE namespace, and this script binds none');
  return servingScopeStub<ScopeDeliveryRpc>(ns, scopeId, env.SCOPE_SUPERVISED);
}

/**
 * Ask the control plane to drain one scope's intents now, as the broker's delivery of one of them.
 * `not-live` when the control plane says the tenant is not live: the intent is the drain's again.
 * `kept` when it says it comes back for what the drain leaves pending; one from before never says so.
 */
export async function askControlPlaneToDrain(env: PlatformBrokerEnv, m: Pick<BrokerMessage, 'tenantId' | 'scopeId'>): Promise<DriveAnswer> {
  if (!env.CONTROL_PLANE_URL || !env.PLATFORM_SECRET) {
    throw new DeliveryFailure('this script has no control plane to ask (CONTROL_PLANE_URL, PLATFORM_SECRET)', { status: 503 });
  }
  const res = await fetch(new URL('/internal/drain-scope', env.CONTROL_PLANE_URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: env.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: m.tenantId, scopeId: m.scopeId, platformRequests: true, events: false, broker: true }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new DeliveryFailure(`the control plane answered ${res.status} to the broker's drain`, { status: res.status });
  }
  const answer = (await res.json().catch(() => ({}))) as { broker?: unknown; brokerKept?: unknown };
  if (answer.broker === 'declined') return 'not-live';
  return answer.brokerKept === true ? 'kept' : 'driven';
}

/**
 * A6 (#3472): ask the control plane to ship one scope's events to the lake now, as the broker's
 * delivery of one of them (`/internal/drain-scope` with `events`, `broker` and `lake`). The control
 * plane ships through the scope's own drain runner, one batch at a time, sealing payloads as its drain
 * does. `shipping` only when the answer says so in so many words (`brokerLake: 'shipping'`): a control
 * plane that does not hold this scope's lake for the broker, or one from before A6 (which answers with
 * no such field), leaves the event to the drain.
 */
export async function askControlPlaneToShip(env: PlatformBrokerEnv, m: Pick<BrokerMessage, 'tenantId' | 'scopeId'>): Promise<LakeShipAnswer> {
  if (!env.CONTROL_PLANE_URL || !env.PLATFORM_SECRET) {
    throw new DeliveryFailure('this script has no control plane to ask (CONTROL_PLANE_URL, PLATFORM_SECRET)', { status: 503 });
  }
  const res = await fetch(new URL('/internal/drain-scope', env.CONTROL_PLANE_URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: env.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: m.tenantId, scopeId: m.scopeId, platformRequests: false, events: true, broker: true, lake: true }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new DeliveryFailure(`the control plane answered ${res.status} to the broker's lake ship`, { status: res.status });
  }
  const answer = (await res.json().catch(() => ({}))) as { brokerLake?: unknown };
  return lakeShipAnswerOf(answer);
}

/** The control plane's answer to a lake ask, read strictly: anything but `brokerLake: 'shipping'` is the drain's. */
export function lakeShipAnswerOf(answer: { brokerLake?: unknown } | null | undefined): LakeShipAnswer {
  return answer?.brokerLake === 'shipping' ? 'shipping' : 'not-owned';
}

/** The platform's delivery broker class, over this kernel: recorder, live receiver, lake receiver and witness. */
export function definePlatformDeliveryBrokerDO<Env extends PlatformBrokerEnv = PlatformBrokerEnv>(
  overrides: {
    settleWaitsMs?: readonly number[];
    drive?: (env: Env, m: BrokerMessage) => Promise<DriveAnswer>;
    /** A6: the lake receiver's ask, for a test script; the control plane's (`askControlPlaneToShip`) otherwise. */
    ship?: (env: Env, m: BrokerMessage) => Promise<LakeShipAnswer>;
    lakeSettleWaitsMs?: readonly number[];
    /** #3491: the app's modules and permissions, for the relay's scope ends. Absent, the broker never relays. */
    relayHost?: PlatformBrokerRelayHost;
  } = {},
): DeliveryBrokerDOClass<Env> {
  return defineDeliveryBrokerDO<Env>({
    relay: (env) => platformBrokerRelay(env, overrides.relayHost),
    shadow: true,
    live: {
      receiver: (env) =>
        liveIntentReceiver({
          state: (m) => scopeOf(env, m.scopeId).intentDeliveryState(m.id),
          drive: (m) => (overrides.drive ? overrides.drive(env, m) : askControlPlaneToDrain(env, m)),
          ...(overrides.settleWaitsMs ? { settleWaitsMs: overrides.settleWaitsMs } : {}),
        }),
    },
    // A6 (#3472): owed only what a scope hands off live with the lake on, which only a control plane
    // with `DELIVERY_BROKER_LAKE` set for that tenant and app tells it to.
    lakeEvents: {
      receiver: (env) =>
        lakeEventReceiver({
          state: (m) => scopeOf(env, m.scopeId).eventLakeState(m.id),
          // K-74: from this script where the uploader gave it the lake writer's bindings and the
          // platform admits it; otherwise the control plane ships.
          ship: async (m) =>
            overrides.ship
              ? overrides.ship(env, m)
              : ((lakeWriterBound(env) ? await shipLakeFromScript(env, m) : null) ?? askControlPlaneToShip(env, m)),
          ...(overrides.lakeSettleWaitsMs ? { settleWaitsMs: overrides.lakeSettleWaitsMs } : {}),
        }),
    },
    witness: (env): WitnessReader => (scope, before, limit, since) =>
      scopeOf(env, scope.scopeId).deliveryWitness(scope.start, before, limit, ...(since === undefined ? [] : [since])),
  });
}

/** What the registry holds: the class, made on first use. */
export type PlatformBrokerFactory = () => DeliveryBrokerDOClass<PlatformBrokerEnv>;

/**
 * Register this kernel's broker for the platform's supplied class to forward to. The first
 * registration in an isolate wins: one bundle has one kernel. `relayHost` is the app's modules and
 * permissions, which `defineScopeDO` passes, so a broker whose script binds the relay's transport
 * reaches the app's scopes through the app's own host (#3491).
 */
export function registerPlatformDeliveryBroker(relayHost?: PlatformBrokerRelayHost): void {
  const slot = globalThis as unknown as Record<symbol, PlatformBrokerFactory | undefined>;
  const key = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
  if (slot[key]) return;
  let made: DeliveryBrokerDOClass<PlatformBrokerEnv> | undefined;
  slot[key] = () => (made ??= definePlatformDeliveryBrokerDO(relayHost ? { relayHost } : {}));
}
