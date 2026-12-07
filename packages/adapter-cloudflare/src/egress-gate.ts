/**
 * The egress gate's entry (broker RFC §8.1, Track D, #3476): the app's common exit to the internet,
 * judged by contracts' `judgeEgress`, as an entrypoint a facet's `fetch` can be pointed at.
 *
 * **Bound nowhere.** No supervisor points a facet's `globalOutbound` at it yet, no platform entry
 * exports it, and nothing reaches it in any environment: every facet the platform loads still has
 * `globalOutbound: null`, and a worker's calls still reach the fence (`apps/vertical-egress`)
 * directly, judged as they are today. It exists so the gate's shape is held in workerd before
 * anything is wired to it (`egress-gate/gate.test.ts`).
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
 * **No rule of its own.** The platform deny list is the caller's to pass and has no default here;
 * there is no tenant policy and no rate limit unless a limiter is passed. Where an admitted call goes
 * (`forward`) is the caller's too: in an app's script, the script's own `fetch`, which the dispatch
 * namespace sends through the fence.
 *
 * Each verdict is one `egress-gate` log line: the verdict, the caller, the host and the method, and
 * nothing else.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
// The zod-free subpath, so the platform can bundle this file on its own (#3476 M3).
import { judgeEgress, type EgressGateVerdict, type EgressRateLimiter } from '@substrat-run/contracts/egress-gate';

/** The caller, as the loader names it in the entrypoint's props. */
export interface EgressGateProps {
  readonly tenant: string;
  readonly app: string;
  readonly version: string;
  /** The version's declared outbound hosts (D-46); `null` for a version pushed before it declared any. */
  readonly hosts: readonly string[] | null;
}

/** One verdict, as the gate logs it. Deliberately no header, body, path or credential. */
export interface EgressGateLine {
  substrat: 'egress-gate';
  verdict: EgressGateVerdict['verdict'] | 'no-caller';
  tenant: string | null;
  app: string | null;
  version: string | null;
  host: string;
  method: string;
}

export interface EgressGateOptions {
  /** Hosts no app may call. Required, with no default: the platform's list is not this file's to pick. */
  platformDeny: readonly string[];
  /** Where an admitted call goes, handed the request exactly as the facet made it. */
  forward(request: Request): Promise<Response>;
  /** A rate limit per (tenant, app, host); none without one. */
  limiter?: EgressRateLimiter;
  /** Where the verdict line goes; `console.log` as JSON by default. */
  log?(line: EgressGateLine): void;
}

const isProps = (p: unknown): p is EgressGateProps => {
  if (typeof p !== 'object' || p === null) return false;
  const { tenant, app, version, hosts } = p as Record<string, unknown>;
  return (
    typeof tenant === 'string' &&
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

/** Judge one call from a facet, and hand it on or refuse it. */
export async function gateEgress(request: Request, props: unknown, options: EgressGateOptions): Promise<Response> {
  const host = new URL(request.url).hostname.toLowerCase();
  const method = request.method;
  const log = options.log ?? ((line: EgressGateLine) => console.log(JSON.stringify(line)));
  if (!isProps(props)) {
    log({ substrat: 'egress-gate', verdict: 'no-caller', tenant: null, app: null, version: null, host, method });
    return refusal('no-caller', 'the gate was reached without a caller its loader named, so nothing is sent');
  }
  const verdict = judgeEgress(
    { hostname: host, method },
    { platformDeny: options.platformDeny, appHosts: props.hosts },
    options.limiter ? { limiter: options.limiter, key: { tenant: props.tenant, app: props.app } } : undefined,
  );
  log({ substrat: 'egress-gate', verdict: verdict.verdict, tenant: props.tenant, app: props.app, version: props.version, host, method });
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
    if (!Array.isArray(options.platformDeny)) throw new Error('egress gate: platformDeny is required, and has no default');
    return gateEgress(request, this.ctx.props, options);
  }
}

/**
 * The gate as an entrypoint class, for a script to export and a loader to point a facet's
 * `globalOutbound` at with the caller in its props. `options` may be read from the script's env.
 */
export function defineEgressGate(options: EgressGateOptions | ((env: unknown) => EgressGateOptions)): typeof EgressGateEntrypoint {
  return class EgressGate extends EgressGateEntrypoint {
    protected override gateOptions(): EgressGateOptions {
      return typeof options === 'function' ? options(this.env) : options;
    }
  };
}
