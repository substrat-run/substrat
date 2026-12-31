import { z } from 'zod';
import type { EgressTenantPolicy } from './egress-gate.js';
import { outboundHost } from './outbound-host.js';

/** The most hosts one list of a tenant's egress policy may name. */
export const EGRESS_POLICY_MAX_HOSTS = 64;

const hosts = z.array(outboundHost).max(EGRESS_POLICY_MAX_HOSTS);

/**
 * A tenant's own egress policy for one app, as it is written and stored (D-91's answer 4): hosts in
 * D-46's grammar, any other spelling refused and never normalised. It narrows what the app's version
 * declares and never widens it: `judgeEgress` asks it only after the platform's rules and the declared
 * hosts have admitted the call, so naming a host here opens nothing.
 *
 * Neither list, or an empty `deny`, narrows nothing. An empty `allow` is refused: `judgeEgress` reads it
 * as "no host at all", so a list emptied one host at a time would turn from the narrowest policy into a
 * total stop, and one left out by mistake into none.
 */
export const egressTenantPolicySchema = z
  .object({
    deny: hosts.optional(),
    allow: hosts.min(1, 'an allow list names at least one host; leave it out to allow what the app declares').optional(),
  })
  .strict();

/** The policy as it is stored: null when it narrows nothing. */
export function egressPolicyToStore(policy: EgressTenantPolicy): EgressTenantPolicy | null {
  const out = {
    ...(policy.deny?.length ? { deny: [...policy.deny] } : {}),
    ...(policy.allow ? { allow: [...policy.allow] } : {}),
  };
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * What a read of the policy answers: the policy, `null` when the tenant set none, or `'unreadable'` when
 * what is stored is not one. The gate sends nothing on `'unreadable'`: it is never read as none.
 */
export type EgressPolicyAnswer = EgressTenantPolicy | null | 'unreadable';

/** Whether two stored policies hold a call to the same hosts, in whatever order they name them. */
export function sameEgressPolicy(a: EgressPolicyAnswer, b: EgressPolicyAnswer): boolean {
  if (a === null || b === null || a === 'unreadable' || b === 'unreadable') return a === b && a !== 'unreadable';
  const named = (list: readonly string[] | undefined) => (list ? JSON.stringify([...new Set(list)].sort()) : '');
  return named(a.deny) === named(b.deny) && named(a.allow) === named(b.allow);
}

/** A policy that crossed a hop, held to the stored shape: anything else, absent included, is `'unreadable'`. */
export function egressPolicyAnswerOf(value: unknown): EgressPolicyAnswer {
  if (value === null) return null;
  const parsed = egressTenantPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : 'unreadable';
}

/**
 * The control plane's answer for one app's policy. `inEffect` says whether the platform holds the app's
 * calls to it; while the gate is off it is `false`, and a screen says so.
 */
export const egressPolicyView = z.object({
  vertical: z.string(),
  policy: egressTenantPolicySchema.nullable(),
  /** What is stored is not a policy. Writing one replaces it. */
  unreadable: z.boolean(),
  /** The hosts the version the tenant's install runs declares (D-46); null when it declared none or none is running. */
  declared: z.array(z.string()).nullable(),
  inEffect: z.boolean(),
});
export type EgressPolicyView = z.infer<typeof egressPolicyView>;
