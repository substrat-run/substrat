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
import { log } from './log.js';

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

/** An exact store that can also say, without counting, whether a key is at its limit. */
export interface ExactStore extends LimitStore {
  over(key: string, rule: LimitRule): boolean;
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
  '/verify-password',
  '/delete-user',
  '/supabase',
  // The three client-authenticating paths are not here: Better Auth does not count them at all
  // with the switch on, and `limitClientAuth` does (below).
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
export function memoryStore(now: () => number = Date.now): ExactStore {
  // Each entry keeps its own end, so pruning for one rule never cuts short another rule's window.
  const counts = new Map<string, { count: number; ends: number }>();
  return {
    over(key, rule) {
      const entry = counts.get(key);
      return !!entry && now() < entry.ends && entry.count >= rule.max;
    },
    async consume(key, rule) {
      const at = now();
      if (counts.size > 10_000) for (const [k, v] of counts) if (at >= v.ends) counts.delete(k);
      const entry = counts.get(key);
      if (!entry || at >= entry.ends) {
        counts.set(key, { count: 1, ends: at + rule.window * 1000 });
        return { allowed: true, retryAfter: null };
      }
      if (entry.count >= rule.max) {
        return { allowed: false, retryAfter: Math.max(1, Math.ceil((entry.ends - at) / 1000)) };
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
      // A credential's limit is counted whoever sends it. From the Worker range (and with no
      // address) Better Auth's key is already one bucket per path, which is right here: people
      // sign in from their own browsers, and a Worker sending passwords or codes is the caller
      // these limits exist for, so it shares that bucket rather than going uncounted.
      if (protectsCredential(key)) return opts.exact.consume(key, rule);
      // Anything else with no caller to count: a request the object builds itself (the outer
      // request was counted, or carries its address on), or one from the Worker range, where
      // hosted apps' servers really do share one address. One bucket would let any caller lock
      // everyone out, so they are left uncounted, as every request is today.
      if (!callerAddress(key.slice(0, key.indexOf('|')))) return { allowed: true, retryAfter: null };
      const binding = bindingFor(opts.bindings, rule);
      if (!binding) return opts.exact.consume(key, rule);
      try {
        const { success } = await binding.limit({ key: `${opts.issuer}|${key}` });
        return success ? { allowed: true, retryAfter: null } : { allowed: false, retryAfter: rule.window };
      } catch (error) {
        // A binding that fails does not take authorize, discovery and the key set down with it.
        log.warn('rate limiting binding failed; counted exactly instead', { error: String(error) });
        return opts.exact.consume(key, rule);
      }
    },
  };
}

/**
 * Cloudflare sets `CF-Connecting-IP` on every Worker's subrequest to another Cloudflare zone to
 * one address, `2a06:98c0:3600::103` (its HTTP headers reference), and Better Auth folds an IPv6
 * address to its /64 before keying. Anything in that /48 is every Worker, not one caller.
 */
export function isWorkerAddress(address: string): boolean {
  return address.trim().toLowerCase().startsWith('2a06:98c0:3600:');
}

/** The address to count a caller under, or null when there is none to count. */
export function callerAddress(address: string | null | undefined): string | null {
  const value = address?.split(',')[0]?.trim();
  if (!value || value === 'no-trusted-ip' || isWorkerAddress(value)) return null;
  return value;
}

/**
 * A request the issuer builds for itself out of a caller's request (the Auth0-style token
 * endpoint, token exchange's and a places report's client check), carrying the caller's address
 * so its limits count that caller rather than no one.
 */
export function carryAddress(inner: Request, outer: Request, header = 'cf-connecting-ip'): Request {
  const address = outer.headers.get(header);
  if (!address) return inner;
  const headers = new Headers(inner.headers);
  headers.set(header, address);
  // The cast is the undici-vs-DOM Request collision of the node tsconfig, not a shape difference.
  return new Request(inner, { headers }) as unknown as Request;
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
  /** The exact count `limitClientAuth` keeps for the three client-authenticating paths. */
  exact: ExactStore;
  /** The one header the runtime vouches for as the caller's address. */
  clientIpHeader: string;
}

/** The part of Better Auth's options the switch sets. */
export function betterAuthRateLimit(limits: AuthRateLimits): Pick<BetterAuthOptions, 'rateLimit'> & {
  ipAddressHeaders: string[];
} {
  return {
    rateLimit: {
      enabled: true,
      customStorage: limits.store,
      // Not counted per address by Better Auth: `limitClientAuth` counts them instead.
      customRules: Object.fromEntries(CLIENT_AUTH_PATHS.map((path) => [path, false])),
    },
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
 *  - A `cooldown` (`max` 1) is one reservation named `key`, good for `window` from the send; a
 *    lapsed one is removed by a conditional delete, which cannot remove one another request just made.
 *  - A `budget` is `max` slots `key:0` … `key:<max-1>`, each good for `window`.
 *
 * `value` is what each row holds (`sent` or `attempt`), as before.
 */
export function reservationStore(
  ctx: ReservationAdapters,
  kind: 'cooldown' | 'budget',
  value: string,
  now: () => number = Date.now,
): LimitStore {
  return {
    async consume(key, rule) {
      const expiresAt = new Date(now() + rule.window * 1000);
      if (kind === 'cooldown') {
        if (rule.max !== 1) throw new Error('a cooldown is one reservation');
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

/**
 * The token endpoint, introspection and revocation: the paths a client authenticates on.
 *
 * Their callers are mostly servers, and a hosted app's server is a Worker. Cloudflare sets
 * `CF-Connecting-IP` on a Worker's subrequest to another Cloudflare zone to one fixed address,
 * the same for every Worker (`SHARED_WORKER_ADDRESS`, and `isWorkerAddress`), and on a same-zone subrequest to the
 * `x-real-ip` the Worker may set itself. Counted per address, every hosted app would share one
 * count per issuer, and one noisy app would answer 429 to everybody's sign-in.
 *
 * So `limitClientAuth` counts them by who they turn out to be, after the issuer has answered:
 *
 *  - A request that presented a client credential (a secret or an assertion) and was not
 *    refused as `invalid_client` authenticated its client: it is counted under that client's id.
 *    Only such a request adds to the count, so a caller naming another app's id cannot raise it;
 *    a request naming a client at its limit is answered 429 before it is handled.
 *  - Anything else (a refused credential, a public client) is counted under the caller's address,
 *    and an address at its limit is answered 429 before it is handled. An address in the Worker
 *    range, or none (a request the object builds without carrying one on), is never counted,
 *    since it is nobody's own: those requests are left as they are today.
 *
 * Both counts are exact, kept in the object that runs Better Auth, and use Better Auth's default
 * rule (100 in 10 seconds).
 */
export const CLIENT_AUTH_PATHS = ['/oauth2/token', '/oauth2/introspect', '/oauth2/revoke'] as const;
/** What Cloudflare documents as `CF-Connecting-IP` on every Worker's cross-zone subrequest. */
export const SHARED_WORKER_ADDRESS = '2a06:98c0:3600::103';
export const CLIENT_AUTH_RULE: LimitRule = { window: 10, max: 100 };

/**
 * The person exchange (#3360) has a limit of its own per (client, person), apart from its client's
 * count. The client there is a master app acting for each person who reached its MCP endpoint, so
 * each person's exchanges get a limit of their own. `personExchangeLimit` checks the pair BEFORE
 * the client is authenticated and counts it only AFTER, so a caller that cannot authenticate as
 * the client spends nothing of the person's; that client check is then left out of the client's
 * count (`uncountedForClient`). A refused credential still counts by address, as any other does.
 *
 * Kept in the same exact store as the client count: the object that runs Better Auth is one per
 * issuer, so the count is the issuer's, not an isolate's. It lives in that object's memory, so a
 * deploy or an eviction of the object starts every count afresh; that is accepted, since the limit
 * is a load limit and a restart is rare beside its window. The window is long enough, and the
 * limit high enough, for one person to reach every app of a large register at once. Requests in
 * flight together can pass it by as many as are in flight, as with the client count.
 */
export const PERSON_EXCHANGE_RULE: LimitRule = { window: 60, max: 300 };

/** The person exchange's limit over `store`: `over` checks without counting, `count` counts one. */
export function personExchangeLimit(store: ExactStore): {
  over(clientId: string, sub: string): number | null;
  count(clientId: string, sub: string): Promise<void>;
} {
  const key = (clientId: string, sub: string) => `person-exchange|${clientId}|${sub}`;
  return {
    over: (clientId, sub) => (store.over(key(clientId, sub), PERSON_EXCHANGE_RULE) ? PERSON_EXCHANGE_RULE.window : null),
    count: async (clientId, sub) => {
      await store.consume(key(clientId, sub), PERSON_EXCHANGE_RULE);
    },
  };
}

/** Requests the issuer built itself for a person exchange's client check. Only code here can add one. */
const uncounted = new WeakSet<object>();

/** Mark a client check the issuer builds for a person exchange, so the client's count leaves it out. */
export function uncountedForClient(request: Request): Request {
  uncounted.add(request);
  return request;
}

/** The client a request names and whether it presented a credential, read from a copy. */
async function claimedClient(request: Request): Promise<{ clientId: string | null; credential: boolean }> {
  let clientId: string | null = null;
  let credential = false;
  const authorization = request.headers.get('authorization') ?? '';
  if (/^basic /i.test(authorization)) {
    try {
      const decoded = atob(authorization.slice(6).trim());
      const colon = decoded.indexOf(':');
      if (colon > 0) {
        clientId = decodeURIComponent(decoded.slice(0, colon));
        credential = decoded.length > colon + 1;
      }
    } catch { /* not a credential */ }
  }
  let body: Record<string, unknown> = {};
  try {
    const type = request.headers.get('content-type') ?? '';
    if (type.includes('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(await request.clone().text()));
    else if (type.includes('application/json')) body = (await request.clone().json()) as Record<string, unknown>;
  } catch { /* an unreadable body names no client */ }
  if (!clientId && typeof body.client_id === 'string' && body.client_id) clientId = body.client_id;
  if (typeof body.client_secret === 'string' && body.client_secret) credential = true;
  if (typeof body.client_assertion === 'string' && body.client_assertion) {
    credential = true;
    if (!clientId) {
      try {
        const payload = JSON.parse(atob(body.client_assertion.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown };
        if (typeof payload.sub === 'string') clientId = payload.sub;
      } catch { /* names no client */ }
    }
  }
  return { clientId, credential };
}

/** Whether the issuer refused the client's credential (RFC 6749 §5.2). */
async function refusedClient(response: Response): Promise<boolean> {
  if (response.status === 401) return true;
  if (response.status < 400) return false;
  try {
    return ((await response.clone().json()) as { error?: unknown }).error === 'invalid_client';
  } catch {
    return false;
  }
}

// The cast is the undici-vs-DOM Response collision of the node tsconfig, not a shape difference.
const tooMany = (retryAfter: number): Response =>
  new Response(JSON.stringify({ error: 'slow_down', error_description: 'Too many requests. Please try again later.' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': String(retryAfter), 'x-retry-after': String(retryAfter) },
  }) as unknown as Response;

/**
 * Cloudflare adds `CF-Worker` to every subrequest a Worker sends out. On a same-zone
 * subrequest `CF-Connecting-IP` is the `x-real-ip` that Worker may set itself (Cloudflare's HTTP
 * headers reference), so whether or not a hosted app can share a zone with its issuer, an address
 * arriving with `CF-Worker` is the Worker's choice and is read as the Worker range. A caller that
 * forges the header only puts itself in the Worker range's bucket.
 */
export function asWorkerIfRelayed(request: Request, clientIpHeader: string): Request {
  if (!request.headers.has('cf-worker') || request.headers.get(clientIpHeader) === SHARED_WORKER_ADDRESS) return request;
  const headers = new Headers(request.headers);
  headers.set(clientIpHeader, SHARED_WORKER_ADDRESS);
  // The cast is the undici-vs-DOM Request collision of the node tsconfig, not a shape difference.
  return new Request(request, { headers }) as unknown as Request;
}

/**
 * `handler` with every request's address read as above, and the three client-authenticating paths
 * counted as described there. The check comes before the handler and the count after it, so
 * requests in flight together can pass a limit by as many as are in flight: a load limit, not a
 * strict one. A refused client credential from the Worker range counts nowhere (its address is
 * nobody's, and only an accepted credential counts under the client's id): the issuer generates
 * client secrets with high entropy, so guessing one is load, not a practical attack.
 */
export function limitClientAuth(
  handler: (request: Request) => Promise<Response>,
  limits: AuthRateLimits,
  basePath: string,
): (request: Request) => Promise<Response> {
  const rule = CLIENT_AUTH_RULE;
  return async (arriving) => {
    // Read off the request as it arrived: a copy made below is not the one the issuer marked.
    const personCheck = uncounted.has(arriving);
    const request = asWorkerIfRelayed(arriving, limits.clientIpHeader);
    const path = new URL(request.url).pathname;
    const which = CLIENT_AUTH_PATHS.find((p) => path === `${basePath}${p}`);
    if (!which || request.method !== 'POST') return handler(request);
    const { clientId, credential } = await claimedClient(request);
    const address = callerAddress(request.headers.get(limits.clientIpHeader));
    const addressKey = address ? `address|${address}|${which}` : null;
    // A person exchange's client check is held to its person's own limit (`personExchangeLimit`).
    const clientKey = clientId && credential && !personCheck ? `client|${clientId}|${which}` : null;
    if (clientKey && limits.exact.over(clientKey, rule)) return tooMany(rule.window);
    if (addressKey && limits.exact.over(addressKey, rule)) return tooMany(rule.window);
    const response = await handler(request);
    const refused = await refusedClient(response);
    if (clientKey && !refused) await limits.exact.consume(clientKey, rule);
    else if (addressKey && (refused || !personCheck)) await limits.exact.consume(addressKey, rule);
    return response;
  };
}
