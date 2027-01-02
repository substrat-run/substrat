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
 * - the live receiver for intents (`liveIntentReceiver`): it reads the intent's state from its scope
 *   (`intentDeliveryState`, an object in this script's `SCOPE` namespace) and asks the control plane
 *   to drain that scope (`/internal/drain-scope` with `broker: true`, over `scopePromptOf`), as the
 *   scope's own wake asks; the drain engine runs the intent, as it always has;
 * - the lake receiver (A6, #3472): it reads whether an event is in the lake from its scope
 *   (`eventLakeState`) and asks the control plane to ship that scope's events (`/internal/drain-scope`
 *   with `events`, `broker` and `lake`); the control plane's drain runner ships them, sealed, as it
 *   always has, and stamps each one shipped;
 * - the peer receiver (D-90 §5), owed only what a scope hands off live with `peer`, which only a control
 *   plane with `DELIVERY_BROKER_PEER` naming that tenant and app tells it to: it reads the queued peer
 *   call from its scope, asks the control plane to deliver that one call (`/internal/drain-scope` with
 *   `broker` and `peerIntent`, over `scopePromptOf`), which runs the drain's own step for it and answers
 *   what the drain would settle, and settles that in the scope with the drain's compare-and-set. Anything
 *   the control plane does not deliver (its switch no longer names the app, a held scope, a control plane
 *   from before this ask) goes to the live receiver, so the drain runs it as before;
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
  peerIntentReceiver,
  platformRequestOf,
  type BrokerMessage,
  type DeliveryReceiver,
  type PeerIntentAnswer,
  type PlatformRequestRawRow,
  type PlatformRequestSettle,
  type DriveAnswer,
  type EventLakeState,
  type HandoffMarks,
  type IntentState,
  type LakeShipAnswer,
  type BrokerRelayOptions,
  type ModuleRegistration,
} from '@substrat-run/kernel';
import {
  brokerPeerAnswerOf,
  PEER_INVOKE_KIND,
  PLATFORM_DELIVERY_BROKER_KEY,
  type BrokerPeerAsk,
  platformRequestId,
  scopeId as scopeIdOf,
  scopeMovingOf,
  SUPERVISOR_RELAY_BINDING,
  tenantId as tenantIdOf,
  type PlatformRequestEntry,
  type PlatformRequestId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { defineDeliveryBrokerDO, type DeliveryBrokerDOClass } from './delivery-broker-do.js';
// A runtime cycle (host.ts reaches scope-do.ts, which registers this broker): safe because the host
// is only constructed inside a broker's constructor, never while the modules are evaluated.
import { CloudflareScopeHost } from './host.js';
import { supervisorRelayRouter, type SupervisorRelayBinding } from './supervisor-relay-router.js';
import { scopePromptOf, type ScopePrompt, type ScopePromptEnv } from './scope-prompt.js';
import { lakeWriterBound, shipLakeFromScript, type LakeWriterEnv } from './lake-writer.js';
import { servingScopeStub } from './scope-facet-move.js';

/** What the platform's broker reads from the script's env. */
export interface PlatformBrokerEnv extends LakeWriterEnv, ScopePromptEnv {
  /** The vertical's scopes, as its scope host names them (`SCOPE.idFromName(scopeId)`). */
  SCOPE?: DurableObjectNamespace;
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

/** The scope's half of A5, over RPC (`ScopeDO.intentDeliveryState`). */
export interface ScopeDeliveryRpc {
  intentDeliveryState(id: string): Promise<IntentState>;
  /** D-90 (§5): one pending intent, for the peer receiver (`ScopeDO.pendingPlatformRequestById`). */
  pendingPlatformRequestById(id: string): Promise<PlatformRequestRawRow | null>;
  /** D-90 (§5): the kernel's settle, with its outcome event (`ScopeDO.settlePlatformRequestWithEvent`). */
  settlePlatformRequestWithEvent(tenantId: TenantId, scopeId: ScopeId, id: PlatformRequestId, outcome: PlatformRequestSettle): Promise<void>;
  /** A6 (#3472): whether one event is in the lake yet (`ScopeDO.eventLakeState`). */
  eventLakeState(id: string): Promise<EventLakeState>;
}

function scopeOf(env: PlatformBrokerEnv, scopeId: string): ScopeDeliveryRpc {
  const ns = env.SCOPE;
  if (!ns) throw new Error('the platform delivery broker reaches scopes through the SCOPE namespace, and this script binds none');
  return servingScopeStub<ScopeDeliveryRpc>(ns, scopeId, env.SCOPE_SUPERVISED);
}

/** This script's ask (`scopePromptOf`), or the failure its broker retries. */
function askOf(env: PlatformBrokerEnv): ScopePrompt {
  const ask = scopePromptOf(env);
  if (!ask) throw new DeliveryFailure('this script has no control plane to ask', { status: 503 });
  return ask;
}

/**
 * Ask the control plane to drain one scope's intents now, as the broker's delivery of one of them.
 * `not-live` when the control plane says the tenant is not live: the intent is the drain's again.
 * `kept` when it says it comes back for what the drain leaves pending; one from before never says so.
 */
export async function askControlPlaneToDrain(
  env: PlatformBrokerEnv,
  m: Pick<BrokerMessage, 'tenantId' | 'scopeId'> & Partial<Pick<BrokerMessage, 'id' | 'type'>>,
): Promise<DriveAnswer> {
  // D-90 (§5): a queued peer call delivered this way names itself (`peerCall`): the way back from the
  // broker's peer receiver, or a call handed off before the scope was told `peer`. Where the control plane
  // gives the scope's peer calls to the broker, its drain runs no other young one, which the peer receiver owns.
  const peerCall = m.type === PEER_INVOKE_KIND && m.id ? { peerCall: m.id } : {};
  const res = await askOf(env)({ tenantId: m.tenantId, scopeId: m.scopeId, platformRequests: true, events: false, broker: true, ...peerCall });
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
  const res = await askOf(env)({ tenantId: m.tenantId, scopeId: m.scopeId, platformRequests: false, events: true, broker: true, lake: true });
  if (!res.ok) {
    await res.body?.cancel();
    throw new DeliveryFailure(`the control plane answered ${res.status} to the broker's lake ship`, { status: res.status });
  }
  const answer = (await res.json().catch(() => ({}))) as { brokerLake?: unknown };
  return lakeShipAnswerOf(answer);
}

/**
 * D-90 (§5): ask the control plane to deliver ONE queued peer call now, as the broker's peer receiver's
 * delivery of it (`/internal/drain-scope` with `broker` and `peerIntent`). The body names the scope and
 * the intent and nothing else: the control plane reads the intent from the scope itself, re-checks the
 * caller's authority at delivery and calls the target keyed by the intent's id, exactly as its drain
 * does, and answers what the drain would settle. Read strictly (`brokerPeerAnswerOf`): any reply that is
 * not a well-formed answer, a control plane from before this ask included, is the drain's. A failed ask
 * is a failure the broker retries; a script with no control plane to ask leaves the call to the drain.
 */
export async function askControlPlaneToDeliverPeer(
  env: PlatformBrokerEnv,
  m: Pick<BrokerMessage, 'tenantId' | 'scopeId' | 'id'>,
): Promise<PeerIntentAnswer> {
  const ask = scopePromptOf(env);
  if (!ask) return { owned: false };
  const body: BrokerPeerAsk = {
    tenantId: tenantIdOf.parse(m.tenantId),
    scopeId: scopeIdOf.parse(m.scopeId),
    platformRequests: false,
    events: false,
    broker: true,
    peerIntent: platformRequestId.parse(m.id),
  };
  const res = await ask(body);
  if (!res.ok) {
    await res.body?.cancel();
    throw new DeliveryFailure(`the control plane answered ${res.status} to the broker's peer delivery`, { status: res.status });
  }
  return brokerPeerAnswerOf(await res.json().catch(() => null)) as PeerIntentAnswer;
}

/** The control plane's answer to a lake ask, read strictly: anything but `brokerLake: 'shipping'` is the drain's. */
export function lakeShipAnswerOf(answer: { brokerLake?: unknown } | null | undefined): LakeShipAnswer {
  return answer?.brokerLake === 'shipping' ? 'shipping' : 'not-owned';
}

/** How long a queued peer call waits for a scope a move holds still: a move changes its route within seconds. */
const SCOPE_MOVING_WAIT_MS = 5_000;

/**
 * D-90 (§5): the platform's peer receiver over a script's own scopes. The broker runs it as an object; its
 * supervisor runs it for a broker in a facet, which gets no way to read a call or to settle one.
 */
export function platformPeerReceiver<Env extends PlatformBrokerEnv>(
  env: Env,
  over: { fallback: DeliveryReceiver; deliver?: (env: Env, m: BrokerMessage, request: PlatformRequestEntry) => Promise<PeerIntentAnswer> },
): DeliveryReceiver {
  return peerIntentReceiver({
    read: async (m) => {
      const row = await scopeOf(env, m.scopeId).pendingPlatformRequestById(m.id).catch((err: unknown) => {
        // A move holds the scope for seconds, and nothing was called: it waits, and no attempt is counted.
        if (scopeMovingOf(err)) throw new DeliveryFailure(`peer call ${m.id} waits for a move of its scope`, { waitMs: SCOPE_MOVING_WAIT_MS });
        throw err;
      });
      return row ? platformRequestOf(row) : null;
    },
    // The control plane reads the intent itself: the broker's copy is only what told it a call is pending.
    deliver: (m, request) => (over.deliver ? over.deliver(env, m, request) : askControlPlaneToDeliverPeer(env, m)),
    settle: (m, outcome) =>
      scopeOf(env, m.scopeId).settlePlatformRequestWithEvent(
        tenantIdOf.parse(m.tenantId),
        scopeIdOf.parse(m.scopeId),
        platformRequestId.parse(m.id),
        outcome,
      ),
    fallback: over.fallback,
  });
}

/** The platform's delivery broker class, over this kernel: live receiver and lake receiver. */
export function definePlatformDeliveryBrokerDO<Env extends PlatformBrokerEnv = PlatformBrokerEnv>(
  overrides: {
    settleWaitsMs?: readonly number[];
    drive?: (env: Env, m: BrokerMessage) => Promise<DriveAnswer>;
    /** A6: the lake receiver's ask, for a test script; the control plane's (`askControlPlaneToShip`) otherwise. */
    ship?: (env: Env, m: BrokerMessage) => Promise<LakeShipAnswer>;
    lakeSettleWaitsMs?: readonly number[];
    /** #3491: the app's modules and permissions, for the relay's scope ends. Absent, the broker never relays. */
    relayHost?: PlatformBrokerRelayHost;
    /**
     * D-90 (§5): the platform's delivery of one queued peer call, for a test script; the control plane's
     * (`askControlPlaneToDeliverPeer`) otherwise.
     */
    peerDeliver?: (env: Env, m: BrokerMessage, request: PlatformRequestEntry) => Promise<PeerIntentAnswer>;
  } = {},
): DeliveryBrokerDOClass<Env> {
  const live = (env: Env) =>
    liveIntentReceiver({
      state: (m) => scopeOf(env, m.scopeId).intentDeliveryState(m.id),
      drive: (m) => (overrides.drive ? overrides.drive(env, m) : askControlPlaneToDrain(env, m)),
      ...(overrides.settleWaitsMs ? { settleWaitsMs: overrides.settleWaitsMs } : {}),
    });
  return defineDeliveryBrokerDO<Env>({
    relay: (env) => platformBrokerRelay(env, overrides.relayHost),
    live: { receiver: live },
    // D-90 (§5): owed only what a scope hands off live with `peer`, which only `DELIVERY_BROKER_PEER` tells it.
    peer: {
      receiver: (env) => platformPeerReceiver(env, { fallback: live(env), ...(overrides.peerDeliver ? { deliver: overrides.peerDeliver } : {}) }),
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
