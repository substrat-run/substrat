import type { EgressRateLimiter } from '@substrat-run/contracts/egress-gate';

/** The counter as Cloudflare binds it (`ratelimits` in wrangler.jsonc, which sets the number). */
export interface EgressRateEnv {
  EGRESS_RATE?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

/**
 * The gate's rate limit (D-91): how often one team's app may call one host in a minute, whether from its routes,
 * its scopes or its connectors. Cloudflare counts in each of its locations apart, so this bounds a runaway
 * loop and is no exact quota. A preview shares its install's count, and each name under a declared wildcard host
 * has its own. None where the deployment binds no counter.
 */
export function egressRateOf(env: EgressRateEnv): EgressRateLimiter | undefined {
  const counter = env.EGRESS_RATE;
  return counter && { take: async ({ tenant, app, host }) => (await counter.limit({ key: `${tenant}/${app}/${host}` })).success };
}
