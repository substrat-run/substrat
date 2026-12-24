/**
 * A supervised scope's exit to the egress gate (#3466, #3476; owner decision 2026-12-08: the gate
 * runs in a platform worker, never in the app's own script).
 *
 * **Switched, off by default.** A supervisor points its facet's `globalOutbound` here only when its
 * env sets `SUBSTRAT_FACET_EGRESS=gate` and binds the platform's gate (`SUBSTRAT_EGRESS_GATE`).
 * Otherwise the facet is loaded with `globalOutbound: null` and has no network, as before. No upload
 * sets either today.
 *
 * **What it adds, and only that.** The entrypoint is platform code exported from the app's script,
 * and only the supervisor sets its props (`ctx.exports`, at the facet's load): the tenant the
 * supervisor pinned for the scope. It writes that tenant into the call as the claimed tenant
 * (`EGRESS_CLAIMED_TENANT_HEADER`), over whatever the facet put there, and hands the call to the gate
 * binding unchanged otherwise. Who the app and version are, and the hosts the version declares, are
 * the gate binding's own props, set at upload: the gate judges with those alone.
 *
 * **And the caller, for the fence** (D-91, broker RFC §6.4): the tenant and the scope the supervisor
 * pinned, as `EGRESS_CALLER_HEADER`, written over whatever the facet put there. The gate never reads it.
 * The fence reads it only for a release whose upload marked it as running the platform's host, where no
 * code the app wrote runs in the script's isolate and so only this exit can have written it; and even
 * then it takes only which scope from it, and asks the directory whose scope it is and of what kind.
 *
 * **The tenant is a claim, and named as one.** Until no code the app wrote runs in the script's
 * isolate (broker RFC §6.4), app code there could reach the gate's binding itself and name any
 * tenant. So the gate takes the claimed tenant for its per-tenant rate limit and its log line alone,
 * marked claimed; what it judges and what any meter bills read only the upload's props. An app can
 * at most mis-attribute its calls among its own tenants.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { EGRESS_CALLER_HEADER, egressCallerHeaderValue } from '@substrat-run/contracts/egress-gate';
import { EGRESS_CLAIMED_TENANT_HEADER } from './egress-gate.js';

/** The export name a script gives this entrypoint, which the supervisor reads off `ctx.exports`. */
export const FACET_EGRESS_ENTRYPOINT = 'SubstratFacetEgress';

/** The switch's value that points a facet at the gate (`SUBSTRAT_FACET_EGRESS`). */
export const FACET_EGRESS_GATE = 'gate';

/**
 * What the supervisor names when it loads a facet: the tenant it pinned, or null before it has, and the
 * scope it is named for (D-91), or null for an unnamed object. Absent from a supervisor from before.
 */
export interface FacetEgressProps {
  readonly tenant: string | null;
  readonly scope?: string | null;
}

export interface FacetEgressEnv {
  /** The platform's egress gate, bound to the app's script with the caller's static props at upload. */
  SUBSTRAT_EGRESS_GATE?: Fetcher;
}

const refusal = (code: string, detail: string): Response =>
  Response.json(
    { type: 'about:blank', title: 'egress refused', status: 403, code, detail },
    { status: 403, headers: { 'content-type': 'application/problem+json' } },
  );

/** The facet's exit: the claimed tenant written in, then the platform's gate. */
export class FacetEgressEntrypoint extends WorkerEntrypoint<FacetEgressEnv> {
  override async fetch(request: Request): Promise<Response> {
    const gate = this.env.SUBSTRAT_EGRESS_GATE;
    if (!gate) return refusal('no-gate', 'this deployment binds no egress gate, so a facet has no network and nothing is sent');
    const props = (this.ctx as unknown as { props?: Partial<FacetEgressProps> }).props;
    const headers = new Headers(request.headers);
    headers.delete(EGRESS_CLAIMED_TENANT_HEADER);
    headers.delete(EGRESS_CALLER_HEADER);
    if (typeof props?.tenant === 'string' && props.tenant !== '') headers.set(EGRESS_CLAIMED_TENANT_HEADER, props.tenant);
    const caller = egressCallerHeaderValue(props?.tenant, props?.scope);
    if (caller !== null) headers.set(EGRESS_CALLER_HEADER, caller);
    return gate.fetch(new Request(request, { headers }));
  }
}
