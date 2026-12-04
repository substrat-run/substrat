import { relayHandoff, supervisorRelayProps, supervisorRelaySender, type PeerCaller } from '@substrat-run/contracts';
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
