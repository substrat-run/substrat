import { gateHostState } from '@substrat-run/contracts';
import { gateEgress } from '@substrat-run/adapter-cloudflare/egress-gate';
import { EGRESS_MUST_GATE_HEADER, type EgressTenantPolicy } from '@substrat-run/contracts/egress-gate';
import { egressRateOf } from './egress-rate.js';
import { GATED_FENCE_VAR } from './gated-caller.js';
import fence, { byCode, hostRefusal, outboundRefused, problemResponse, refusedMark, type Env, type GatedTrust } from './worker.js';

/**
 * D-91 (`docs/architecture/vertical-connectors.md` §6.3): the gate in front of an app's own connector code,
 * for a release on the platform's host. That code has no network: each of its requests is made by the host,
 * inside the router's dispatch, so it arrives here under the router's policy and not at the `EgressGate`
 * entrypoint. It is judged as a facet's call is (the platform's deny list, the version's hosts, the team's own
 * list, the rate limit), and the fence then judges it under that same policy, where a credential is put in.
 *
 * The host says so itself on each request (`EGRESS_MUST_GATE_HEADER`), since the control plane's record of it may
 * be missing: never written, or withdrawn while an upload runs. Such a request, and one whose build this
 * deployment's table has no row for, is refused and may be tried again.
 *
 * Null for every other call, which the fence judges alone as before: no connector call, a script of the app's
 * own, or the fence's switch off.
 */
export function gateConnectorCall(request: Request, env: Env, ctx?: ExecutionContext, trust?: GatedTrust): Promise<Response> | null {
  const policy = env.OUTBOUND_POLICY;
  const release = policy?.hostRelease;
  const must = request.headers.has(EGRESS_MUST_GATE_HEADER);
  if (env[GATED_FENCE_VAR] !== 'on' || (!must && release === undefined)) return null;
  const host = new URL(request.url).hostname;
  const refuse = (detail: string) => Promise.resolve(outboundRefused(env, 'refused', host, policy?.slug ?? null, `${detail} (D-91)`));
  if (!policy || release === undefined) return refuse("this app's calls to other hosts are not sent, because the platform has no record of the host it runs on. This passes by itself when a push has just been made; if it stays, push the app again");
  const state = gateHostState(release.digest, trust?.builds);
  if (state !== 'trusted') return refuse(hostRefusal(state));
  return gated(request, { ...policy, slug: policy.slug ?? '' }, release.egressPolicy, env, ctx);
}

async function gated(
  request: Request,
  policy: { slug: string; tenant: string; hosts: string[] | null; connectionHost?: string },
  egressPolicy: unknown,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  let admitted = false;
  const answer = await gateEgress(
    request,
    // The address this connection's customer typed in is this one call's own, so the gate admits it beside the version's.
    { tenant: policy.tenant, app: policy.slug, version: 'connector', hosts: [...(policy.hosts ?? []), ...(policy.connectionHost ? [policy.connectionHost] : [])] },
    {
      limiter: egressRateOf(env),
      forward: (r) => {
        admitted = true;
        return fence.fetch(r, env, ctx);
      },
      tenantPolicy: () => {
        // `null` is a team with no list. Anything else that is not one is not known, and nothing is sent.
        if (egressPolicy === null) return null;
        if (typeof egressPolicy !== 'object') throw new Error("the team's policy for this app is not known");
        return egressPolicy as EgressTenantPolicy;
      },
    },
    env,
  );
  if (admitted) return answer;
  // Marked as the platform's, as every refusal here is, so the connector's host blames no provider for it.
  const { code, detail } = (await answer.json()) as { code: string; detail: string };
  const host = new URL(request.url).hostname;
  const wait = answer.headers.get('retry-after');
  return problemResponse(byCode(answer.status === 429 ? 'rate_limited' : 'forbidden', detail), { ...refusedMark(), ...(wait ? { 'retry-after': wait } : {}) }, { error: 'outbound refused', host, vertical: policy.slug, verdict: code });
}
