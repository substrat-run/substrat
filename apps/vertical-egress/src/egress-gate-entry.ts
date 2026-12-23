import { EgressGateEntrypoint, type EgressGateOptions } from '@substrat-run/adapter-cloudflare/egress-gate';
import { fenceGatedCall, type Env } from './worker.js';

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
 * copy's call (#2005), until a call through the gate can show it comes from the install: behind
 * `GATED_FENCE=on`, a release its upload marked `isolated` (none yet) is judged as a dispatch for the
 * caller a platform exit wrote (`trustedGatedCall`).
 */
export class EgressGate extends EgressGateEntrypoint {
  protected override gateOptions(): EgressGateOptions {
    const props = this.ctx.props;
    const env = this.env as Env;
    return { forward: (request) => fenceGatedCall(request, props, env, this.ctx) };
  }
}
