import {
  relayHandoff,
  relaySubscribersQuery,
  supervisorRelayProps,
  supervisorRelaySender,
  type PeerCaller,
  type RelaySubscriber,
} from '@substrat-run/contracts';
import { createRelaySubscribersReader, type RelaySubscribersRow } from '@substrat-run/adapter-cloudflare/routing';
import { carryRelay, refusedRelay, type BrokerRelayOutcome, type Env } from './worker.js';

/**
 * The broker relay over the supervisor's transport (#3491, Track B): a delivery broker's pass, run
 * by the platform supervisor that owns its alarm, hands one message to another app's broker.
 *
 * **The calling app is the binding's `props`**, which only the uploader sets
 * (`SUPERVISOR_RELAY_BINDING`, `@substrat-run/contracts`), never an argument. **The tenant and the
 * sending scope are the supervisor's claim** (`sender`), which the router never writes as given: the
 * message must name the same scope, and the directory must hold that scope to a live primary
 * instance of the binding's app in that tenant (`carryRelay`'s gates 3 and 4, as for a peer call's
 * caller). A request is held to the version's `substrat.calls`, from the same props. The K-66 lines
 * on the envelope are then written from what the router checked.
 *
 * **Held until the owner decides.** Before RFC §6.4 holds, code the app wrote runs in the script's
 * isolate beside the supervisor and could call the binding naming another tenant's scope of the
 * same app, which the directory would admit. Whether to admit that, off by default, as a known limit
 * or to wait for §6.4 is the owner's call (#3491). Until then the entrypoint passes `held`, and every
 * call is a failure the sender retries, since it says nothing about the message.
 */
export async function handleSupervisorRelay(
  env: Env,
  rawProps: unknown,
  rawSender: unknown,
  rawHandoff: unknown,
  admission: SupervisorRelayAdmission,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<BrokerRelayOutcome> {
  const secret = env.PLATFORM_SECRET;
  if (!secret) {
    console.error('router: PLATFORM_SECRET is not configured — refusing every broker relay');
    return { ok: false, status: 503, message: 'this router is not configured for broker relays' };
  }
  // A binding without the props the uploader writes is the platform's mistake, which a re-upload
  // fixes: the sender keeps the message and retries rather than settling it as refused.
  const props = supervisorRelayProps.safeParse(rawProps);
  if (!props.success) return { ok: false, status: 503, message: 'this binding carries no app the uploader set, so the router cannot name the caller' };
  if (admission === 'held') {
    return { ok: false, status: 503, message: `this router admits no supervisor relay yet, so '${props.data.app}' relays nothing over this binding (#3491)` };
  }
  const sender = supervisorRelaySender.safeParse(rawSender);
  if (!sender.success) return refusedRelay('the sender names one tenant and one scope');
  const parsed = relayHandoff.safeParse(rawHandoff);
  if (!parsed.success) return refusedRelay('the handoff names one receiving app and one well-formed message');
  const caller: PeerCaller = {
    vertical: props.data.app,
    tenantId: sender.data.tenantId,
    scopeId: sender.data.scopeId,
    calls: props.data.calls,
    // A broker relays on its own account: it is never a hop in a chain of peer calls.
    depth: 0,
  };
  return carryRelay(env, secret, caller, parsed.data, ctx);
}

/**
 * Whether the router admits a supervisor relay at all. `held` until the owner decides how the
 * transport meets RFC §6.4 (#3491); the entrypoint passes nothing else.
 */
export type SupervisorRelayAdmission = 'held' | 'open';

/**
 * What the subscribers entrypoint answers: the subscribing apps, or a failure the sending broker
 * retries (a refused caller included: its standing can change, as a peer caller's can).
 */
export type SupervisorSubscribersOutcome = { ok: true; subscribers: RelaySubscriber[] } | { ok: false; status: number; message: string };

/**
 * A sending broker's `subscribers` over the supervisor's transport (K-74, #3491): which apps of its
 * tenant subscribe to one event type from the calling app, each with the receiver policy its running
 * version declares (`importDelivery`, outside the permission registry). The answer is the directory's
 * (`ControlPlaneDO.relaySubscribers`), read once per message: the sending relay keeps the resolution
 * beside the message, so a retry does not ask again.
 *
 * The caller is named as `relay` names it: the app from the binding's `props`, which only the uploader
 * sets, and the tenant and scope from the supervisor's `sender`, which the directory holds to a live
 * primary install of that app in that tenant before anything is listed. **Held as `relay` is**, for the
 * same reason (#3491): the entrypoint passes `held`, so every call fails, retried, and reads nothing.
 */
export async function handleSupervisorSubscribers(
  env: Env,
  rawProps: unknown,
  rawSender: unknown,
  rawQuery: unknown,
  admission: SupervisorRelayAdmission,
  read: (tenantId: string, callerScopeId: string, callerVertical: string, type: string) => Promise<RelaySubscribersRow> =
    // D-83 (#3530): a named environment's broker is told its pairs' subscribers only while relays between environments are on.
    createRelaySubscribersReader(env.CONTROL_PLANE, env.ENVIRONMENT_BROKER_RELAY === 'on' ? { environments: true } : undefined),
): Promise<SupervisorSubscribersOutcome> {
  const props = supervisorRelayProps.safeParse(rawProps);
  if (!props.success) return { ok: false, status: 503, message: 'this binding carries no app the uploader set, so the router cannot name the caller' };
  if (admission === 'held') {
    return { ok: false, status: 503, message: `this router answers no supervisor relay yet, so '${props.data.app}' is told no subscribers over this binding (#3491)` };
  }
  const sender = supervisorRelaySender.safeParse(rawSender);
  if (!sender.success) return { ok: false, status: 400, message: 'the sender names one tenant and one scope' };
  const query = relaySubscribersQuery.safeParse(rawQuery);
  if (!query.success) return { ok: false, status: 400, message: 'the query names one event type' };
  const row = await read(sender.data.tenantId, sender.data.scopeId, props.data.app, query.data.type);
  if (row.caller.state !== 'ok') {
    return {
      ok: false,
      status: 403,
      message:
        row.caller.state === 'unknown'
          ? `scope ${sender.data.scopeId} is not an instance of '${props.data.app}' in this tenant`
          : `'${props.data.app}' relays nothing from a scope that is not a live primary install (${row.caller.state}${row.caller.status ? `, ${row.caller.status}` : ''})`,
    };
  }
  return { ok: true, subscribers: row.subscribers };
}
