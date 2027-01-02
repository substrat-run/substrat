// The zod-free module, so `@substrat-run/contracts/egress-gate` imports nothing else (#3476 M3).
import { matchesOutboundHost } from './outbound-match.js';

/**
 * The gate's decision (broker RFC §8.1, Track D, #3476): whether one outward call from an app may
 * leave, judged on three levels of rule, then a rate limit. The gate is the app's common exit to the
 * internet; the fence behind it (`apps/vertical-egress`) is the only place a credential is injected.
 *
 * **The gate never touches a credential, and its input cannot carry one.** It is handed the host and
 * the method, never a header, a body or a resolver. A call that asks the fence to inject a
 * credential names it by reference (`CREDENTIAL_REF_HEADER`), and the gate passes that reference on
 * as it came: the request it lets out is the request it was given.
 *
 * Order, first refusal wins:
 * 1. the platform's rules, which hold for every app, a version with no declared surface included: its
 *    deny list (`platformEgressDeny`), then no address literal at all (`isEgressAddressLiteral`), as a
 *    public read names its host by DNS (D-86) — a list of names cannot hold that rule;
 * 2. the hosts the app's version declares (D-46); `null` is a version pushed before the declaration,
 *    passed as `unenforced` exactly as the fence passes it today;
 * 3. the tenant's own policy, which narrows and never widens: a host it denies is refused, and when it
 *    names an allow list, a host outside it is refused;
 * 4. a rate limit per (tenant, app, host), through a port the gate's host supplies.
 *
 * Not wired: the gate's entrypoint is adapter-cloudflare's `defineEgressGate`, which an app's script
 * exports and a supervisor points a facet's `fetch` at (Track B, #3466). Nothing points at it yet, and
 * a worker's calls reach the fence directly, judged as they are today. Hosts use the outbound grammar
 * (D-46); the target is judged as its canonical name, lowercased with no trailing dot.
 */

/**
 * Whether `host`, canonical (lowercased, no trailing dot), is an address rather than a name: an IPv6
 * literal (as a URL spells it, in brackets, or bare with its colons), or a name whose last label is a
 * number, decimal or `0x` hex, which a URL parser reads as an IPv4 address in every spelling it takes
 * (`10.0.0.1`, `127.1`, `2130706433`, `0x7f.1`, `0177.0.0.1`). What a public read refuses as an
 * address (D-86), and what no declared host can be: D-46's grammar ends a host in a label that starts
 * with a letter, so the rule refuses nothing an app may declare.
 */
export function isEgressAddressLiteral(host: string): boolean {
  if (host.startsWith('[') || host.includes(':')) return true;
  const last = host.slice(host.lastIndexOf('.') + 1);
  return /^\d+$/.test(last) || /^0x[0-9a-f]*$/i.test(last);
}

/** What the gate judges: where the call goes and how. Deliberately no headers, body or credential. */
export interface EgressGateTarget {
  hostname: string;
  method: string;
}

/** The tenant's own rule for one app's calls. It narrows what the app declares, never widens it. */
export interface EgressTenantPolicy {
  /** Hosts this tenant refuses to let the app call. */
  deny?: readonly string[];
  /** When present, the only hosts this tenant lets the app call. Absent: whatever the app declares. */
  allow?: readonly string[];
}

export interface EgressGateRules {
  /** Hosts no app may call. The platform's, held for every app and version. */
  platformDeny: readonly string[];
  /** The version's declared outbound surface; `null` for a version pushed before it existed. */
  appHosts: readonly string[] | null;
  /** The calling tenant's policy, when it set one. */
  tenant?: EgressTenantPolicy;
}

/** The key a rate limit is counted under: the calling tenant and app, and the destination host. */
export interface EgressRateKey {
  tenant: string;
  app: string;
  host: string;
}

/** Counts one call against its key's limit. `false`: the limit is spent, and the call is refused. */
export interface EgressRateLimiter {
  take(key: EgressRateKey): boolean;
}

export type EgressGateRefusal = 'platform-denied' | 'undeclared' | 'tenant-denied' | 'rate-limited';

/** What the gate decided, as the meter records it. A refusal says which rule refused, never a value. */
export type EgressGateVerdict =
  | { allowed: true; verdict: 'allowed' | 'unenforced' }
  | { allowed: false; verdict: EgressGateRefusal; detail: string };

/** Judge one call. Pure but for the limiter, which is asked only once every rule has admitted the call. */
export function judgeEgress(
  target: EgressGateTarget,
  rules: EgressGateRules,
  limit?: { limiter: EgressRateLimiter; key: Omit<EgressRateKey, 'host'> },
): EgressGateVerdict {
  // The canonical DNS name, as `publicReadRefusal` takes it: `metadata.internal.` is the same host as
  // `metadata.internal`, and every rule and the rate key below judge that one name. The shared
  // `matchesOutboundHost` is deliberately left as it is: it also judges live declarations and
  // credential bindings, and normalising there would widen them.
  const host = target.hostname.toLowerCase().replace(/\.$/, '');
  if (matchesOutboundHost(host, rules.platformDeny)) {
    return { allowed: false, verdict: 'platform-denied', detail: `'${host}' is on the platform's deny list, and no app may call it` };
  }
  if (isEgressAddressLiteral(host)) {
    return { allowed: false, verdict: 'platform-denied', detail: `'${host}' is an address, and a call leaves only for a host named by DNS` };
  }
  const declared = rules.appHosts !== null;
  if (declared && !matchesOutboundHost(host, rules.appHosts!)) {
    return { allowed: false, verdict: 'undeclared', detail: `'${host}' is not in this app's declared outbound surface` };
  }
  if (rules.tenant?.deny && matchesOutboundHost(host, rules.tenant.deny)) {
    return { allowed: false, verdict: 'tenant-denied', detail: `this tenant does not let the app call '${host}'` };
  }
  if (rules.tenant?.allow && !matchesOutboundHost(host, rules.tenant.allow)) {
    return { allowed: false, verdict: 'tenant-denied', detail: `'${host}' is outside the hosts this tenant lets the app call` };
  }
  if (limit && !limit.limiter.take({ ...limit.key, host })) {
    return { allowed: false, verdict: 'rate-limited', detail: `the rate limit for '${host}' is spent` };
  }
  return { allowed: true, verdict: declared ? 'allowed' : 'unenforced' };
}

/**
 * D-91 (broker RFC §6.4): the caller a platform exit (adapter-cloudflare's `SubstratFacetEgress`, the
 * routes module's `SubstratRoutesEgress`) names on every call it hands the gate, as JSON
 * `{"tenant","scope"}`: the tenant and the scope the platform pinned for the isolate the call came from,
 * written over whatever the call carried. The gate never reads it. The fence reads it only for a release
 * whose upload marked it as running the platform's host (`isolated`, with a trusted host digest), and even
 * then takes only which scope from it: whether that scope is the tenant's and the app's, whether it is
 * active and whether it is the install are the directory's answer. Removed from every call before
 * anything is sent.
 */
export const EGRESS_CALLER_HEADER = 'x-substrat-egress-caller';

/**
 * What the platform's host puts on each request it makes for an app's own connector code (D-91): "this must be
 * gated". The control plane's record of which host a release runs is written beside the upload and may be missing,
 * so the host says it too, and the egress worker sends such a request only with that record of a build it trusts.
 * The code can neither set it nor take it off. An app's own script that writes it is refused, and gains nothing.
 * Removed from every call before anything is sent.
 */
export const EGRESS_MUST_GATE_HEADER = 'x-substrat-egress-must-gate';

/** The caller header's value for a pinned tenant and scope, or null when either is not pinned yet. */
export function egressCallerHeaderValue(tenant: unknown, scope: unknown): string | null {
  if (typeof tenant !== 'string' || tenant === '' || typeof scope !== 'string' || scope === '') return null;
  return JSON.stringify({ tenant, scope });
}
