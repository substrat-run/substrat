/**
 * The relay in front of an outside connector's release (docs/rfc/outside-connectors.md §4; Q1, owner
 * decision 2026-12-08): the outbound worker of the outside connectors' own dispatch namespace, and
 * an entry of its own, deployed beside this package's vertical egress and never in its place.
 *
 * Every request a release's script makes reaches this worker, with the dispatch parameter the control
 * plane set on the call (`OUTSIDE_CONNECTOR`, contracts' `outsideConnectorEgressCall`): the provider,
 * the digest, and the one connection, tenant and app the call is made for. The script cannot read or
 * change it. Nothing else is judged, and **without it nothing leaves**: unlike the vertical egress,
 * there is no unenforced path for an old dispatcher, since no outside connector predates this.
 *
 * A request leaves only when all of these hold:
 * - it is https, to a host the release's manifest declares (`hosts`);
 * - the host is no address literal, no private or metadata name, and none of the platform's own
 *   (`platformEgressDeny` over `PLATFORM_BASE_DOMAINS`; a deployment naming none refuses all);
 * - a credential it names by reference (`x-substrat-credential`) resolves for that one connection,
 *   while it still selects that release, to a field the approved manifest declares with `injectAs`,
 *   whose hosts admit the request (the control plane's `CredentialResolverCalls`).
 *
 * The reference and every other `x-substrat-*` header are removed before it leaves; the value is added
 * as the manifest declares and is never logged, metered or handed back. A redirect is not followed
 * here: it goes back to the script, whose next request comes through again (`redirect: 'manual'`).
 */
import {
  CREDENTIAL_REF_HEADER,
  OUTSIDE_CONNECTOR_EGRESS_PARAMETER,
  PROBLEM_CONTENT_TYPE,
  isEgressAddressLiteral,
  matchesOutboundHost,
  outsideConnectorEgressCall,
  parsePlatformBaseDomains,
  platformEgressDeny,
  problemForStatus,
  substratError,
  toProblem,
  type ErrorCode,
  type OutsideConnectorEgressCall,
  type Problem,
} from '@substrat-run/contracts';
import { inject, type InjectionEnv } from './credential-injection.js';

export interface OutsideConnectorEgressEnv extends Pick<InjectionEnv, 'CREDENTIALS'> {
  /** The dispatch parameter, set by the control plane on every call into a release's script. */
  [OUTSIDE_CONNECTOR_EGRESS_PARAMETER]?: unknown;
  /** The platform's own base domains, comma-separated. None: every request is refused. */
  PLATFORM_BASE_DOMAINS?: string;
  ANALYTICS?: AnalyticsEngineDataset;
}

const EGRESS_HEADER = 'x-substrat-egress';

type Verdict = 'allowed' | 'injected' | 'refused';

function meter(env: OutsideConnectorEgressEnv, call: OutsideConnectorEgressCall | null, hostname: string, verdict: Verdict): void {
  env.ANALYTICS?.writeDataPoint({
    blobs: [hostname, `outside-${verdict}`, call?.tenant ?? '', call ? `${call.provider}@${call.digest.slice(0, 12)}` : ''],
    indexes: [call?.provider ?? 'unnamed'],
  });
}

function refusal(env: OutsideConnectorEgressEnv, call: OutsideConnectorEgressCall | null, hostname: string, problem: Problem): Response {
  meter(env, call, hostname, 'refused');
  // The rule that refused, and never a value.
  console.warn(JSON.stringify({ msg: 'outside connector egress refused', host: hostname, provider: call?.provider ?? null, detail: problem.detail }));
  return new Response(JSON.stringify(problem), {
    status: problem.status,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE, [EGRESS_HEADER]: 'refused' },
  });
}

const byCode = (code: ErrorCode, detail: string): Problem => toProblem(substratError(code, detail));

/** The headers that leave: the script's own, less every `x-substrat-*` it wrote. */
function withoutPlatformHeaders(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (name.startsWith('x-substrat-')) headers.delete(name);
  return new Request(request, { headers, redirect: 'manual' });
}

/** Judge one request a release's script made, and send it or refuse it. */
export async function outsideConnectorEgress(request: Request, env: OutsideConnectorEgressEnv): Promise<Response> {
  const url = new URL(request.url);
  const hostname = url.hostname.toLowerCase();
  const parsed = outsideConnectorEgressCall.safeParse(env[OUTSIDE_CONNECTOR_EGRESS_PARAMETER]);
  if (!parsed.success) {
    return refusal(env, null, hostname, byCode('forbidden', 'this request carries no outside connector call the control plane named, so nothing leaves (#2614)'));
  }
  const call = parsed.data;
  const named = `release ${call.digest.slice(0, 12)} of '${call.provider}'`;
  if (url.protocol !== 'https:') {
    return refusal(env, call, hostname, byCode('forbidden', `${named} reaches its hosts over https only; this request is ${url.protocol.replace(/:$/, '')} (#2614)`));
  }
  if (isEgressAddressLiteral(hostname)) {
    return refusal(env, call, hostname, byCode('forbidden', `${named} reaches hosts by name only, never an address (#2614)`));
  }
  const domains = parsePlatformBaseDomains(env.PLATFORM_BASE_DOMAINS);
  if (domains.length === 0) {
    return refusal(env, call, hostname, byCode('unavailable', 'this relay names none of the platform\'s own domains, so it sends nothing (#2614)'));
  }
  if (matchesOutboundHost(hostname, platformEgressDeny(domains))) {
    return refusal(env, call, hostname, byCode('forbidden', `${named} may not reach '${hostname}': a private name, a metadata service or the platform's own (#2614)`));
  }
  if (!matchesOutboundHost(hostname, call.hosts)) {
    return refusal(env, call, hostname, byCode('forbidden', `'${hostname}' is not a host ${named} declares in its manifest's outbound (#2614)`));
  }
  const reference = request.headers.get(CREDENTIAL_REF_HEADER);
  // The request is copied once: a copy takes over its body, so a second copy of the original would
  // throw (or send a disturbed body) for every request that has one.
  let outgoing = withoutPlatformHeaders(request);
  let verdict: Verdict = 'allowed';
  if (reference !== null) {
    // `inject` takes the reference as a string, so it is handed the copy the platform's headers left.
    const injected = await inject(
      outgoing,
      hostname,
      reference,
      { outsideConnector: { provider: call.provider, digest: call.digest }, vertical: call.vertical, tenantId: call.tenant, connectionId: call.connection },
      env,
    );
    if (!injected.ok) {
      const problem = 'code' in injected ? byCode(injected.code, injected.detail) : problemForStatus(injected.status, injected.detail);
      return refusal(env, call, hostname, problem);
    }
    // A release's manifest declares a header scheme alone; a value placed in a body needs its answer read.
    if (injected.screen) return refusal(env, call, hostname, byCode('forbidden', `${named} may have a credential injected into a header only (#2614)`));
    outgoing = injected.request;
    verdict = 'injected';
  }
  meter(env, call, hostname, verdict);
  const response = await fetch(outgoing);
  // The refusal mark is this relay's alone: a provider's own copy never reaches the script.
  if (!response.headers.has(EGRESS_HEADER) || response.status === 101) return response;
  const unmarked = new Response(response.body, response);
  unmarked.headers.delete(EGRESS_HEADER);
  return unmarked;
}

export default {
  fetch(request: Request, env: OutsideConnectorEgressEnv): Promise<Response> {
    return outsideConnectorEgress(request, env);
  },
};
