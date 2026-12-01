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
 * - the comparison's witness: each scope's own rows (`deliveryWitness`), read at comparison time.
 */
import {
  DeliveryFailure,
  liveIntentReceiver,
  type BrokerMessage,
  type DeliveryWitness,
  type DriveAnswer,
  type HandoffMarks,
  type IntentState,
  type WitnessReader,
} from '@substrat-run/kernel';
import { PLATFORM_DELIVERY_BROKER_KEY } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { defineDeliveryBrokerDO, type DeliveryBrokerDOClass } from './delivery-broker-do.js';

/** What the platform's broker reads from the script's env. */
export interface PlatformBrokerEnv {
  /** The vertical's scopes, as its scope host names them (`SCOPE.idFromName(scopeId)`). */
  SCOPE?: DurableObjectNamespace;
  CONTROL_PLANE_URL?: string;
  PLATFORM_SECRET?: string;
}

/** The scope's half of A5, over RPC (`ScopeDO.deliveryWitness`, `ScopeDO.intentDeliveryState`). */
export interface ScopeDeliveryRpc {
  deliveryWitness(after: HandoffMarks, before: string, limit: number, since?: string): Promise<DeliveryWitness[]>;
  intentDeliveryState(id: string): Promise<IntentState>;
}

function scopeOf(env: PlatformBrokerEnv, scopeId: string): ScopeDeliveryRpc {
  const ns = env.SCOPE;
  if (!ns) throw new Error('the platform delivery broker reaches scopes through the SCOPE namespace, and this script binds none');
  return ns.get(ns.idFromName(scopeId)) as unknown as ScopeDeliveryRpc;
}

/**
 * Ask the control plane to drain one scope's intents now, as the broker's delivery of one of them.
 * `not-live` when the control plane says the tenant is not live: the intent is the drain's again.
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
  const answer = (await res.json().catch(() => ({}))) as { broker?: unknown };
  return answer.broker === 'declined' ? 'not-live' : 'driven';
}

/** The platform's delivery broker class, over this kernel: recorder, live receiver and witness. */
export function definePlatformDeliveryBrokerDO<Env extends PlatformBrokerEnv = PlatformBrokerEnv>(
  overrides: { settleWaitsMs?: readonly number[]; drive?: (env: Env, m: BrokerMessage) => Promise<DriveAnswer> } = {},
): DeliveryBrokerDOClass<Env> {
  return defineDeliveryBrokerDO<Env>({
    shadow: true,
    live: {
      receiver: (env) =>
        liveIntentReceiver({
          state: (m) => scopeOf(env, m.scopeId).intentDeliveryState(m.id),
          drive: (m) => (overrides.drive ? overrides.drive(env, m) : askControlPlaneToDrain(env, m)),
          ...(overrides.settleWaitsMs ? { settleWaitsMs: overrides.settleWaitsMs } : {}),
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
 * registration in an isolate wins: one bundle has one kernel.
 */
export function registerPlatformDeliveryBroker(): void {
  const slot = globalThis as unknown as Record<symbol, PlatformBrokerFactory | undefined>;
  const key = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
  if (slot[key]) return;
  let made: DeliveryBrokerDOClass<PlatformBrokerEnv> | undefined;
  slot[key] = () => (made ??= definePlatformDeliveryBrokerDO());
}
