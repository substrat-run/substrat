import { EgressGateEntrypoint, gateEgress } from '@substrat-run/adapter-cloudflare/egress-gate';
import { egressRateOf } from './egress-rate.js';
import { fenceGatedCall, gatedPolicy, type Env, type GatedTrust } from './worker.js';

/**
 * D-91, broker RFC §8.1 (owner decision 2026-12-08: the gate runs in a platform worker): the egress
 * gate, deployed as an entrypoint of the fence's own worker. The uploader binds a script to it as
 * `SUBSTRAT_EGRESS_GATE` when the control plane names this worker in `EGRESS_GATE_SERVICE`, with the
 * app, the version and its declared hosts in the binding's props, which only an upload sets.
 *
 * The gate judges with adapter-cloudflare's `gateEgress` (the platform's deny list, fed from this
 * worker's `SUBSTRAT_PLATFORM_DOMAINS`, then the declared hosts) and never reads a header, a body or
 * a credential. A call it admits goes to `fenceGatedCall` in this same isolate, so a gate and a fence
 * are always the same deployment and nothing travels between them. The fence refuses it there, as a
 * copy's call (#2005), unless the call can show where it comes from: behind `GATED_FENCE=on`, a
 * release its upload marked `isolated` on a platform host build this deployment trusts is judged as a
 * dispatch for the caller a platform exit wrote, once the directory confirms that caller's scope and
 * kind (`trustedGatedCall`). A revoked build's calls are refused.
 *
 * On that same path, the only one a call can leave by, the gate is handed the tenant's own policy for the
 * app (`gatedPolicy`, D-91's answer 4), read off the one directory answer the fence then judges the scope
 * by, and the rate limit (`egressRateOf`). Anywhere else it is handed neither, and the fence refuses the call as before.
 */
export class EgressGate extends EgressGateEntrypoint {
  override fetch(request: Request): Promise<Response> {
    return gateAndFence(request, this.ctx.props, this.env as Env, this.ctx);
  }
}

/** One call through the gate and, admitted, the fence. `trust` is a test's table of host builds. */
export function gateAndFence(request: Request, props: unknown, env: Env, ctx?: ExecutionContext, trust?: GatedTrust): Promise<Response> {
  const policy = gatedPolicy(request, props, env, trust);
  const forward = (admitted: Request) => fenceGatedCall(admitted, props, env, ctx, trust, policy?.confirmed);
  if (policy === null) return gateEgress(request, props, { forward }, env);
  return gateEgress(request, { ...(props as object), tenant: policy.tenant }, { forward, tenantPolicy: policy.tenantPolicy, limiter: egressRateOf(env) }, env);
}
