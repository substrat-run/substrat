/**
 * The issuer's rate limits, behind one interface (K-83, question 9).
 *
 * Every limit the issuer keeps asks a `LimitStore`: Better Auth's per-address limits (through its
 * `rateLimit.customStorage`) and the issuer's own per-account and per-address counters (a code's
 * attempts, a mail's cooldown). Which store answers is decided here, by what the limit protects:
 *
 *  - A limit that protects a credential (a password, a one-time code, a reset, a client secret)
 *    is answered by an EXACT store, always: Better Auth's in an in-memory count kept by the object
 *    that runs it, the issuer's own in the verification rows it has always reserved. Cloudflare's
 *    binding is approximate, counts per location and can let a limit through while its counts
 *    catch up, so it does not hold such a limit and is never asked for one.
 *  - Any other limit (plain traffic: authorize, discovery, the session, the account pages) is
 *    answered by Cloudflare's rate limiting binding where one is bound with that limit's own
 *    count and period, and by the exact store where none is (local, the node suites, self-host,
 *    and a pushed issuer, whose upload carries no such binding).
 *
 * All of it sits behind one switch, `AUTH_RATE_LIMITS=on`. Off, which is the default, the issuer
 * builds Better Auth exactly as before: its own limiter, on only where `NODE_ENV` is `production`,
 * which nothing sets for this worker, keyed on `x-forwarded-for`. On, Better Auth's limits are
 * enabled everywhere and keyed on the address the runtime vouches for (`cf-connecting-ip` in the
 * worker, the accepted socket on the node server). The issuer's own counters ask the same
 * interface whichever way the switch stands; their store is the one they always had.
 */
import type { BetterAuthOptions } from 'better-auth';

/** One limit: at most `max` within `window` seconds. Better Auth's own rule shape. */
export interface LimitRule {
  window: number;
  max: number;
}

/** What a store answers. `retryAfter` is in seconds, or null when the store does not say. */
export interface LimitDecision {
  allowed: boolean;
  retryAfter: number | null;
}

/** The one interface every limit asks. Better Auth's `customStorage` has the same shape. */
export interface LimitStore {
  consume(key: string, rule: LimitRule): Promise<LimitDecision>;
}

/** The switch, read from the runtime's environment. Anything but `on` leaves it off. */
export const RATE_LIMITS_SWITCH = 'AUTH_RATE_LIMITS';
export const rateLimitsOn = (value: string | undefined): boolean => value?.trim().toLowerCase() === 'on';

/** Cloudflare's binding, as the runtime hands it over (`env.<name>.limit({ key })`). */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * The bindings this issuer declares, each with the limit and period its wrangler entry gives it.
 * The runtime does not tell a binding its own limit, so it is written here as well, and
 * `test/rate-limits.test.ts` holds the two to agree. A binding answers only a rule equal to its
 * own: Cloudflare allows a period of 10 or 60 seconds alone, so a rule with any other window
 * stays on the exact store.
 */
export const RATE_LIMIT_BINDINGS = {
  /** Better Auth's default rule: 100 requests in 10 seconds, per address and path. */
  AUTH_RATE_LIMIT_TRAFFIC: { window: 10, max: 100 },
} as const satisfies Record<string, LimitRule>;
export type RateLimitBindingName = keyof typeof RATE_LIMIT_BINDINGS;
export type RateLimitBindings = Partial<Record<RateLimitBindingName, RateLimitBinding>>;

/**
 * Paths (under Better Auth's base path) whose limits protect a credential. Better Auth's own
 * tighter rules cover the first five; the rest take a secret or a code under its default rule.
 * A path on this list never reaches the binding, whatever its rule.
 */
const CREDENTIAL_PATHS = [
  '/sign-in',
  '/sign-up',
  '/change-password',
  '/change-email',
  '/request-password-reset',
  '/forget-password',
  '/reset-password',
  '/send-verification-email',
  '/verify-email',
  '/email-otp',
  '/two-factor',
  '/magic-link',
  '/phone',
  '/bankid',
  '/github-email',
  '/invitation',
  '/oauth2/token',
  '/oauth2/introspect',
  '/oauth2/revoke',
];

/** Whether a Better Auth key (`<address>|<path>`) names a path whose limit protects a credential. */
export function protectsCredential(key: string): boolean {
  const path = key.slice(key.indexOf('|') + 1);
  return CREDENTIAL_PATHS.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));
}

/**
 * An exact count in this isolate's memory: Better Auth's own memory store, kept per instance so
 * each issuer object has its own. Exact for an issuer whose Better Auth runs in its one object,
 * which is where it runs today (K-83 has not moved it). A window starts at the first request and
 * the next request after it starts a new one, as Better Auth's does.
 */
export function memoryStore(now: () => number = Date.now): LimitStore {
  const counts = new Map<string, { count: number; start: number }>();
  return {
    async consume(key, rule) {
      const at = now();
      const windowMs = rule.window * 1000;
      if (counts.size > 10_000) for (const [k, v] of counts) if (at - v.start >= windowMs) counts.delete(k);
      const entry = counts.get(key);
      if (!entry || at - entry.start >= windowMs) {
        counts.set(key, { count: 1, start: at });
        return { allowed: true, retryAfter: null };
      }
      if (entry.count >= rule.max) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.start + windowMs - at) / 1000)) };
      }
      entry.count += 1;
      return { allowed: true, retryAfter: null };
    },
  };
}

/**
 * Better Auth's store when the switch is on: a credential's limit, or a rule no binding is bound
 * for, goes to `exact`; anything else to the binding bound for exactly that rule. `issuer` keeps
 * issuers apart in a binding's namespace, which every issuer the script serves shares.
 */
export function routedStore(opts: { exact: LimitStore; bindings?: RateLimitBindings; issuer: string }): LimitStore {
  return {
    async consume(key, rule) {
      if (protectsCredential(key)) return opts.exact.consume(key, rule);
      const binding = bindingFor(opts.bindings, rule);
      if (!binding) return opts.exact.consume(key, rule);
      const { success } = await binding.limit({ key: `${opts.issuer}|${key}` });
      return success ? { allowed: true, retryAfter: null } : { allowed: false, retryAfter: rule.window };
    },
  };
}

function bindingFor(bindings: RateLimitBindings | undefined, rule: LimitRule): RateLimitBinding | undefined {
  if (!bindings) return undefined;
  for (const name of Object.keys(RATE_LIMIT_BINDINGS) as RateLimitBindingName[]) {
    const declared = RATE_LIMIT_BINDINGS[name];
    if (declared.window === rule.window && declared.max === rule.max && bindings[name]) return bindings[name];
  }
  return undefined;
}

/** The bindings found on a runtime environment, by name; absent ones are left out. */
export function bindingsOf(env: object): RateLimitBindings {
  const found: RateLimitBindings = {};
  for (const name of Object.keys(RATE_LIMIT_BINDINGS) as RateLimitBindingName[]) {
    const value = (env as Record<string, unknown>)[name];
    if (value && typeof (value as RateLimitBinding).limit === 'function') found[name] = value as RateLimitBinding;
  }
  return found;
}

/** What `buildAuth` is handed when the switch is on. Absent, Better Auth is built as before. */
export interface AuthRateLimits {
  /** Asked for each of Better Auth's limits. */
  store: LimitStore;
  /** The one header the runtime vouches for as the caller's address. */
  clientIpHeader: string;
}

/** The part of Better Auth's options the switch sets. */
export function betterAuthRateLimit(limits: AuthRateLimits): Pick<BetterAuthOptions, 'rateLimit'> & {
  ipAddressHeaders: string[];
} {
  return {
    rateLimit: { enabled: true, customStorage: limits.store },
    ipAddressHeaders: [limits.clientIpHeader],
  };
}

/** The adapter calls a reservation needs, as Better Auth's context hands them to an endpoint. */
export interface ReservationAdapters {
  internalAdapter: {
    reserveVerificationValue(data: { identifier: string; value: string; expiresAt: Date }): Promise<unknown>;
  };
  adapter: {
    deleteMany(data: { model: string; where: { field: string; value: string | Date; operator?: 'lt' }[] }): Promise<unknown>;
  };
}

/**
 * The issuer's own per-account and per-address counters: exact, durable, in the person's
 * partition, and kept exactly as they were (K-83: "the counters already kept per person as
 * verification rows stay as they are"). The identifiers are the ones erasure reads
 * (`user-erasure.ts`), so they are written here unchanged:
 *
 *  - `max` 1 is a cooldown: one reservation named `key`, good for `window` from the send; a lapsed
 *    one is removed by a conditional delete, which cannot remove one another request just made.
 *  - `max` above 1 is a budget of slots `key:0` … `key:<max-1>`, each good for `window`.
 *
 * `value` is what each row holds (`sent` or `attempt`), as before.
 */
export function reservationStore(ctx: ReservationAdapters, value: string, now: () => number = Date.now): LimitStore {
  return {
    async consume(key, rule) {
      const expiresAt = new Date(now() + rule.window * 1000);
      if (rule.max === 1) {
        await ctx.adapter.deleteMany({ model: 'verification', where: [
          { field: 'identifier', value: key },
          { field: 'expiresAt', value: new Date(now()), operator: 'lt' },
        ] });
        return { allowed: Boolean(await ctx.internalAdapter.reserveVerificationValue({ identifier: key, value, expiresAt })), retryAfter: null };
      }
      for (let i = 0; i < rule.max; i++) {
        if (await ctx.internalAdapter.reserveVerificationValue({ identifier: `${key}:${i}`, value, expiresAt })) return { allowed: true, retryAfter: null };
      }
      return { allowed: false, retryAfter: null };
    },
  };
}
