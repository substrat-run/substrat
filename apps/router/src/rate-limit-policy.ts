/**
 * Which budgets one resolved request is counted against (#130, #3706).
 *
 * Every surface is counted by the DEFAULT policy unless the router's own configuration puts it
 * under the PUBLIC DELIVERY policy, which exists for high-volume anonymous traffic: podcast and
 * media downloads, public feeds. A podcast download is many `Range` requests, and a mobile
 * carrier puts thousands of listeners behind one CGNAT address. Under the default policy an
 * anonymous caller's credential budget is keyed by that address, so a release morning answers
 * 429 on audio files — a broken download, not a throttled API call.
 *
 * - **default**: the credential bucket (a bearer, else a session cookie, else the address) and
 *   the address bucket, with the budgets `RATE_LIMITS` declares. Today's behaviour, unchanged.
 * - **public delivery**: the address is counted in a bucket of its own, `RATE_LIMIT_PUBLIC_IP`,
 *   with the budget `RATE_LIMIT_PUBLIC.ip` declares. A caller presenting a credential is still
 *   counted per credential, at the default budget — a token is one caller wherever it calls
 *   from. An anonymous caller is not: for it that bucket would be the address again, at the
 *   lower limit, which is the failure above.
 *
 * The surface is the one the directory RESOLVED for the hostname (`RouteTarget.surface`) and
 * never anything the request says: an inbound `x-substrat-surface` is stripped before dispatch
 * and read by nothing here, so no caller can choose the larger budget.
 *
 * The public policy is always bounded. It has an address budget or it is not applied: a
 * malformed `RATE_LIMIT_PUBLIC`, or one naming a surface while `RATE_LIMIT_PUBLIC_IP` is not
 * bound, leaves those surfaces on the default policy with a log line — never on no limit at all.
 *
 * The configuration is the router's own for now (`wrangler.jsonc`): nothing a tenant or a
 * vertical declares selects a policy yet.
 */
import {
  parseRateLimits,
  presentsRateLimitCredential,
  surfaceName,
  type RateLimitBucket,
  type RateLimiter,
  type RateLimitPolicy,
} from '@substrat-run/contracts';
import type { RateLimitDO } from './celld.js';

/** The router's bindings and vars this reads. */
export interface RateLimitEnv {
  RATE_LIMIT_DO?: DurableObjectNamespace<RateLimitDO>;
  RATE_LIMIT_CREDENTIAL?: RateLimiter;
  RATE_LIMIT_IP?: RateLimiter;
  /** #3706: the public delivery address bucket. Its own namespace, so it never spends the default one. */
  RATE_LIMIT_PUBLIC_IP?: RateLimiter;
  /** The default budgets, `{ credential, ip }`: the binding's limit cannot be read at runtime. */
  RATE_LIMITS?: unknown;
  /** #3706: `{ surfaces: string[], ip: { limit, period } }` — absent means no surface is public. */
  RATE_LIMIT_PUBLIC?: unknown;
}

/** The public delivery policy, as configured. */
export interface PublicDeliveryPolicy {
  readonly surfaces: ReadonlySet<string>;
  readonly ip: RateLimitPolicy;
}

/**
 * Read `RATE_LIMIT_PUBLIC`, or `undefined` when it is not a complete, well-formed policy. Strict
 * as `parseRateLimits` is: a typo must be loud, never a silently different budget.
 */
export function parsePublicDeliveryPolicy(value: unknown): PublicDeliveryPolicy | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { surfaces, ip } = value as { surfaces?: unknown; ip?: unknown };
  if (!Array.isArray(surfaces) || surfaces.length === 0) return undefined;
  if (!surfaces.every((s) => surfaceName.safeParse(s).success)) return undefined;
  // One budget is parsed the way the default ones are, so the two cannot disagree about what a
  // well-formed budget is.
  const budget = parseRateLimits({ credential: ip, ip })?.ip;
  if (!budget) return undefined;
  return { surfaces: new Set(surfaces as string[]), ip: budget };
}

/** What `selectRateLimits` decided: what to count, or why nothing is counted. */
export type RateLimitSelection =
  | { readonly count: false; readonly unavailable?: string }
  | {
      readonly count: true;
      readonly policy: 'default' | 'public';
      readonly policies: Readonly<Record<RateLimitBucket, RateLimitPolicy>>;
      readonly limiters: Readonly<Partial<Record<RateLimitBucket, RateLimiter>>>;
      /** Set when the public policy was named for this surface and could not be applied. */
      readonly fallback?: string;
    };

function configuredLimits(value: unknown) {
  if (typeof value !== 'string') return parseRateLimits(value);
  try {
    return parseRateLimits(JSON.parse(value));
  } catch {
    return undefined;
  }
}

/** The policy and budgets one request on `surface` is counted under. */
export function selectRateLimits(env: RateLimitEnv, surface: string, headers: Headers): RateLimitSelection {
  // Never fill in a deliberately unbound Cloudflare bucket.
  const native = env.RATE_LIMIT_CREDENTIAL || env.RATE_LIMIT_IP || env.RATE_LIMIT_PUBLIC_IP;
  const objects = native ? undefined : env.RATE_LIMIT_DO;
  if (!native && !objects) return { count: false };
  const defaults = configuredLimits(env.RATE_LIMITS);
  if (!defaults) return { count: false, unavailable: 'RATE_LIMITS is missing or malformed; requests are not being limited' };
  const limiter = (bucket: RateLimitBucket, binding?: RateLimiter): RateLimiter | undefined =>
    objects ? { limit: ({ key }) => objects.getByName(`${bucket}:${key}`).take(defaults[bucket]) } : binding;
  const byDefault = {
    count: true,
    policy: 'default',
    policies: defaults,
    limiters: { credential: limiter('credential', env.RATE_LIMIT_CREDENTIAL), ip: limiter('ip', env.RATE_LIMIT_IP) },
  } as const;
  if (env.RATE_LIMIT_PUBLIC === undefined) return byDefault;
  const publicPolicy = parsePublicDeliveryPolicy(env.RATE_LIMIT_PUBLIC);
  if (!publicPolicy) {
    return { ...byDefault, fallback: 'RATE_LIMIT_PUBLIC is malformed; every surface is counted by the default policy' };
  }
  if (!publicPolicy.surfaces.has(surface)) return byDefault;
  if (!env.RATE_LIMIT_PUBLIC_IP) {
    return { ...byDefault, fallback: 'RATE_LIMIT_PUBLIC_IP is not bound; this public surface is counted by the default policy' };
  }
  const credential = presentsRateLimitCredential(headers) ? env.RATE_LIMIT_CREDENTIAL : undefined;
  return {
    count: true,
    policy: 'public',
    policies: { credential: defaults.credential, ip: publicPolicy.ip },
    limiters: { ip: env.RATE_LIMIT_PUBLIC_IP, ...(credential ? { credential } : {}) },
  };
}
