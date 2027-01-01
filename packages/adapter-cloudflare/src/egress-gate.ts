/**
 * The egress gate's entry (broker RFC §8.1, Track D, #3476): the app's common exit to the internet,
 * judged by contracts' `judgeEgress`, as an entrypoint a facet's `fetch` can be pointed at.
 *
 * **Deployed as an entrypoint of the fence's worker** (`apps/vertical-egress`'s `EgressGate`, reached
 * from this package's `./egress-gate` subpath), whose admitted calls go to the fence in the same
 * isolate (which refuses them until a call can show it comes from the install, #2005). An upload binds a script to it only when the control plane names that worker in
 * `EGRESS_GATE_SERVICE`. A worker's own calls still reach the fence directly, judged as they are
 * today. Its shape is held in workerd here (`egress-gate/gate.test.ts`) and the deployed chain in
 * the fence's suite (`gate-hop.workerd.test.ts`).
 *
 * **Who is calling comes from the loader, never the caller.** The calling tenant, app and version,
 * and the hosts that version declares, are the entrypoint's `ctx.props`, which only the script that
 * loads the facet can set (as `SubstratPassEgress` takes its run). A gate reached without them refuses.
 *
 * **Only the host and the method are judged.** The gate never reads a header, a body or a
 * credential. A call it admits is handed on as it came: a credential reference
 * (`CREDENTIAL_REF_HEADER`) passes through unresolved, for the fence to inject or refuse. A call it
 * refuses is answered 403 with a problem document, and nothing is sent: `forward` is not called and
 * the body is never read.
 *
 * **Fed the platform's deny list.** Given no `platformDeny`, the gate judges with contracts'
 * `platformEgressDeny`, built from the platform's own domains its deployment names in
 * `SUBSTRAT_PLATFORM_DOMAINS` (comma-separated, the variable the pass box reads for a public read).
 * A gate whose deployment names none refuses every call (`no-deny-list`) rather than let an app reach
 * the platform as a stranger. Every address literal is refused besides (`judgeEgress`). A `platformDeny`
 * passed in replaces the list, for a host that judges with its own. No tenant policy is judged unless
 * a `tenantPolicy` port is passed, as the egress worker does where a gated call can leave, and no rate limit unless a limiter is. Where an admitted call goes (`forward`) is the caller's: in
 * the fence's worker, the fence's own judgement of a gated call (`fenceGatedCall`).
 *
 * Each verdict is one `egress-gate` log line: the verdict, the caller, the host and the method, and
 * nothing else.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
// The zod-free subpath, so the platform can bundle this file on its own (#3476 M3).
import { judgeEgress, type EgressGateVerdict, type EgressRateLimiter, type EgressTenantPolicy } from '@substrat-run/contracts/egress-gate';
import { PLATFORM_EGRESS_DENY, platformEgressDeny } from '@substrat-run/contracts/egress-deny';

/** Where a deployment names the platform's own base domains, comma-separated: what the gate denies besides the fixed list. */
export const EGRESS_GATE_PLATFORM_DOMAINS_VAR = 'SUBSTRAT_PLATFORM_DOMAINS';

/**
 * The tenant a supervised scope's own exit (`SubstratFacetEgress`, `facet-egress.ts`) names on a
 * facet's call, for a gate whose props name no tenant: a gate in a platform worker, bound to the
 * app's script with static props. It is a **claim**: until no code the app wrote runs in the script's
 * isolate (broker RFC §6.4), app code there could send any tenant to the gate's binding. So it keys
 * the rate limit and the log line alone, and the log says it was claimed; what the gate judges, and
 * what any meter bills, reads only the props an upload set (owner decision 2026-12-08). The gate
 * removes it before a call goes on, so it never leaves the platform.
 */
export const EGRESS_CLAIMED_TENANT_HEADER = 'x-substrat-egress-tenant';

/** D-91: the caller a platform exit names for the fence (contracts' `EGRESS_CALLER_HEADER`), re-exported beside the gate. */
export { EGRESS_CALLER_HEADER, egressCallerHeaderValue } from '@substrat-run/contracts/egress-gate';

/** The caller, as the loader names it in the entrypoint's props. */
export interface EgressGateProps {
  /**
   * The calling tenant, when the props can name it (a loader in the same script). A gate bound with
   * static props at upload has none, and reads the claimed tenant (`EGRESS_CLAIMED_TENANT_HEADER`).
   */
  readonly tenant?: string;
  readonly app: string;
  readonly version: string;
  /** The version's declared outbound hosts (D-46); `null` for a version pushed before it declared any. */
  readonly hosts: readonly string[] | null;
}

/** One verdict, as the gate logs it. Deliberately no header, body, path or credential. */
export interface EgressGateLine {
  substrat: 'egress-gate';
  verdict: EgressGateVerdict['verdict'] | 'no-caller' | 'no-deny-list' | 'tenant-unproven' | 'tenant-policy-unavailable';
  tenant: string | null;
  /** The tenant is the call's claim (`EGRESS_CLAIMED_TENANT_HEADER`), never the props'. */
  tenantClaimed?: true;
  app: string | null;
  version: string | null;
  host: string;
  method: string;
}

export interface EgressGateOptions {
  /**
   * Hosts no app may call, in place of the platform's. Absent: the platform's list, fed from the
   * domains the deployment names (`EGRESS_GATE_PLATFORM_DOMAINS_VAR`), and refusing every call when
   * it names none.
   */
  platformDeny?: readonly string[];
  /** Where an admitted call goes, handed the request exactly as the facet made it. */
  forward(request: Request): Promise<Response>;
  /** A rate limit per (tenant, app, host); none without one. */
  limiter?: EgressRateLimiter;
  /**
   * The calling tenant's policy for this app (§8, the gate's row): `undefined` or `null` when the
   * tenant set none. Absent: no tenant policy is judged. The egress worker passes one over the directory's
   * answer, only where its fence can let a gated call leave (`gatedPolicy`). Given, the gate asks it only for a tenant the props name, and only once the platform's
   * rules and the declared hosts have admitted the call; a call whose props name no tenant (a gate
   * bound with static props, where the tenant is at most a claim) is refused as `tenant-unproven`, and
   * a port that throws or answers anything but a policy of host lists as `tenant-policy-unavailable`.
   * Either way nothing is sent: a policy the gate cannot know is never judged as no policy. An
   * absent `allow` narrows nothing; `allow: []` lets the app call no host at all.
   */
  tenantPolicy?(key: { tenant: string; app: string }): EgressTenantPolicy | null | undefined | Promise<EgressTenantPolicy | null | undefined>;
  /** Where the verdict line goes; `console.log` as JSON by default. */
  log?(line: EgressGateLine): void;
}

const isProps = (p: unknown): p is EgressGateProps => {
  if (typeof p !== 'object' || p === null) return false;
  const { tenant, app, version, hosts } = p as Record<string, unknown>;
  return (
    (tenant === undefined || typeof tenant === 'string') &&
    typeof app === 'string' &&
    typeof version === 'string' &&
    (hosts === null || (Array.isArray(hosts) && hosts.every((h) => typeof h === 'string')))
  );
};

const refusal = (code: string, detail: string): Response =>
  Response.json(
    { type: 'about:blank', title: 'egress refused', status: 403, code, detail },
    { status: 403, headers: { 'content-type': 'application/problem+json' } },
  );

/**
 * The deny list a gate judges with: the one it was given, else the platform's, fed from the domains
 * `env` names. Null when it was given none and `env` names no domain: the list would lack the
 * platform's own, so the gate refuses rather than judge with part of it.
 */
function denyListOf(options: EgressGateOptions, env: unknown): readonly string[] | null {
  if (options.platformDeny !== undefined) return options.platformDeny;
  const raw = typeof env === 'object' && env !== null ? (env as Record<string, unknown>)[EGRESS_GATE_PLATFORM_DOMAINS_VAR] : undefined;
  const deny = platformEgressDeny(typeof raw === 'string' ? raw.split(',') : []);
  return deny.length > PLATFORM_EGRESS_DENY.length ? deny : null;
}

/**
 * A canonical host pattern, D-46's grammar (contracts' `outboundHost`, written out here because the
 * gate is bundled without zod): a lowercase hostname, or `*.` and one, with no trailing dot, space,
 * scheme, port or path. `matchesOutboundHost` compares a list's entries as written, so any other
 * spelling matches nothing, and a deny entry spelt so would deny nothing.
 */
const CANONICAL_HOST = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/;
const isHostList = (v: unknown): v is readonly string[] =>
  Array.isArray(v) && v.every((h) => typeof h === 'string' && h.length <= 253 && CANONICAL_HOST.test(h));

/**
 * The tenant's policy as the port answers it: `undefined` when it set none, or `false` when it cannot
 * be known — the port threw, or answered anything but an object holding only `deny` and `allow` lists
 * of canonical host patterns. A key the gate does not know is refused rather than ignored, as is an
 * entry not in canonical form, and neither is normalised: a misspelt `allow` would pass as no
 * narrowing, a deny entry spelt otherwise would deny nothing, and a policy that needs normalising is
 * one nobody reviewed in the form the gate reads. The port's error is never logged or answered.
 */
async function tenantPolicyOf(
  port: NonNullable<EgressGateOptions['tenantPolicy']>,
  key: { tenant: string; app: string },
): Promise<EgressTenantPolicy | undefined | false> {
  let answer: unknown;
  try {
    answer = await port(key);
  } catch {
    return false;
  }
  if (answer === undefined || answer === null) return undefined;
  if (typeof answer !== 'object' || Array.isArray(answer)) return false;
  const policy = answer as Record<string, unknown>;
  for (const [k, v] of Object.entries(policy)) {
    if ((k !== 'deny' && k !== 'allow') || !isHostList(v)) return false;
  }
  return { ...(policy.deny ? { deny: policy.deny as readonly string[] } : {}), ...(policy.allow ? { allow: policy.allow as readonly string[] } : {}) };
}

/**
 * Judge one call from a facet, and hand it on or refuse it. `env` is the gate's own, read only for
 * the platform's domains when `options` passes no deny list.
 */
export async function gateEgress(request: Request, props: unknown, options: EgressGateOptions, env?: unknown): Promise<Response> {
  const host = new URL(request.url).hostname.toLowerCase();
  const method = request.method;
  const log = options.log ?? ((line: EgressGateLine) => console.log(JSON.stringify(line)));
  if (!isProps(props)) {
    log({ substrat: 'egress-gate', verdict: 'no-caller', tenant: null, app: null, version: null, host, method });
    return refusal('no-caller', 'the gate was reached without a caller its loader named, so nothing is sent');
  }
  // The tenant the props name, else the one the call claims: for the rate limit and the log alone.
  // The claim never leaves: it is removed whichever tenant is used.
  const claimed = request.headers.get(EGRESS_CLAIMED_TENANT_HEADER);
  if (claimed !== null) (request = new Request(request)).headers.delete(EGRESS_CLAIMED_TENANT_HEADER);
  const who = props.tenant === undefined && claimed !== null ? { tenant: claimed, tenantClaimed: true as const } : { tenant: props.tenant ?? null };
  const line = { substrat: 'egress-gate' as const, ...who, app: props.app, version: props.version, host, method };
  const platformDeny = denyListOf(options, env);
  if (platformDeny === null) {
    log({ ...line, verdict: 'no-deny-list' });
    return refusal('no-deny-list', "the gate's deployment names none of the platform's domains, so its deny list is incomplete and nothing is sent");
  }
  const target = { hostname: host, method };
  // The limiter counts a call only once every rule has admitted it, the tenant's policy included.
  const limit = options.limiter ? { limiter: options.limiter, key: { tenant: who.tenant ?? '', app: props.app } } : undefined;
  let verdict: EgressGateVerdict;
  if (options.tenantPolicy === undefined) {
    verdict = judgeEgress(target, { platformDeny, appHosts: props.hosts }, limit);
  } else {
    // The platform's rules and the declared hosts first, so a call they refuse asks no one.
    verdict = judgeEgress(target, { platformDeny, appHosts: props.hosts });
    if (verdict.allowed) {
      if (props.tenant === undefined) {
        log({ ...line, verdict: 'tenant-unproven' });
        return refusal('tenant-unproven', "the gate's caller names no tenant its loader set, so the tenant's policy cannot be judged and nothing is sent");
      }
      const tenant = await tenantPolicyOf(options.tenantPolicy, { tenant: props.tenant, app: props.app });
      if (tenant === false) {
        log({ ...line, verdict: 'tenant-policy-unavailable' });
        return refusal('tenant-policy-unavailable', "the tenant's policy for this app could not be read, so nothing is sent");
      }
      verdict = judgeEgress(target, { platformDeny, appHosts: props.hosts, tenant }, limit);
    }
  }
  log({ ...line, verdict: verdict.verdict });
  if (!verdict.allowed) return refusal(verdict.verdict, verdict.detail);
  return options.forward(request);
}

/** The gate as an entrypoint. Its options come from `defineEgressGate`; the class alone refuses to run. */
export class EgressGateEntrypoint extends WorkerEntrypoint {
  protected gateOptions(): EgressGateOptions {
    throw new Error('egress gate: defined with no options; use defineEgressGate');
  }

  override async fetch(request: Request): Promise<Response> {
    const options = this.gateOptions();
    if (options.platformDeny !== undefined && !Array.isArray(options.platformDeny)) throw new Error('egress gate: platformDeny is a list of hosts');
    return gateEgress(request, this.ctx.props, options, this.env);
  }
}

/**
 * The gate as an entrypoint class, for a script to export and a loader to point a facet's
 * `globalOutbound` at with the caller in its props. `options` may be read from the script's env, and
 * the platform's deny list is fed from it when `options` passes none.
 */
export function defineEgressGate(options: EgressGateOptions | ((env: unknown) => EgressGateOptions)): typeof EgressGateEntrypoint {
  return class EgressGate extends EgressGateEntrypoint {
    protected override gateOptions(): EgressGateOptions {
      return typeof options === 'function' ? options(this.env) : options;
    }
  };
}
