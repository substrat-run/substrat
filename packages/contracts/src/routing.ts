import { z } from 'zod';
import { instant, scopeId, tenantId, verticalSlug } from './ids.js';

/**
 * The hostname map (K-26; control-plane.md §4.7).
 *
 * §4.2 provisions a scope; nothing gave it a URL. This is the directory data a
 * single environment-wide router resolves against — `hostname → (tenant, scope,
 * vertical, surface, region)` — before dispatching to the vertical's worker.
 */

/**
 * Which app answers on this hostname.
 *
 * §5.5 originally specified one hostname per scope, which is already wrong: the
 * shop fronts a storefront AND a back office from ONE scope, and RallyPoint a
 * player app and a manager console. Same data, different audience and chrome — the
 * split is deliberate and never a second source of truth.
 *
 * Vertical vocabulary, deliberately: the kernel never branches on it, exactly as it
 * never branches on `scope.kind`. It is carried so the router knows where to send
 * the request, and the vertical decides what that name means.
 */
export const surfaceName = z.string().min(1).max(32);

/**
 * A surface a vertical DECLARES it serves (package.json `substrat.surfaces` → the
 * deploy manifest → the registry). Labels only, today — the kernel and router stay
 * indifferent; what the declaration buys is operator UX: a hostname-binding picker
 * instead of free text, and a push-time warning when a version stops declaring a
 * surface that hostnames are still bound to. Free-text `surfaceName` remains valid
 * everywhere — an undeclared surface is not an error.
 *
 * This object is also the anchor #111 ("app as a first-class surface") extends when a
 * surface grows into a real authority boundary: a per-surface OPERATION-SET (the
 * scoped subset an app token may call, and the filter its OAS view is cut by) attaches
 * HERE, as optional additive fields — never as a second, competing surface list. Until
 * then the declaration must not be read as enforcement: it names, it does not gate.
 */
export const declaredSurface = z.object({
  name: surfaceName,
  label: z.string().min(1).max(80),
});
export type DeclaredSurface = z.infer<typeof declaredSurface>;

/**
 * Where the hostname's traffic may be processed.
 *
 * The DO jurisdiction (K-7) pins storage and execution and is fixed at provisioning.
 * This is the OTHER half: Regional Services pins TLS termination and processing.
 *
 * **This column records the region; it does not cause it** (K-30). TLS terminates
 * before any of our code runs, so nothing read from here can move it — the region is
 * enforced by a wildcard Regional Hostnames config per jurisdiction
 * (`*.eu.substrat.run`), and default hostnames carry the jurisdiction in the name.
 * What this column is *for* — per K-30 — is letting the router detect a CONTRADICTION
 * between the edge configuration and the directory, and refuse the request. **Nothing
 * does that today** (#958), and this docblock used to say otherwise. The resolved route
 * target carries no jurisdiction to compare a region against — neither adapter's
 * hostname read joins `scopes.jurisdiction` — and `apps/router/src/worker.ts` declines
 * the comparison by name, calling it a third enforcement point that can disagree. So
 * read this as a region RECORDED: a value to compare, not a comparison anyone makes.
 *
 * The same reasoning says it should be derived from the scope's jurisdiction rather than
 * accepted as an independent input: two values that must agree, supplied separately,
 * eventually disagree — and this is the one an EU claim rests on. `bindHostname` does
 * not enforce that yet either.
 *
 * Null means unconstrained. Widening beyond `eu` is additive; Cloudflare also offers
 * `us` and `fedramp`, and `us` is needed as soon as a second jurisdiction ships.
 */
export const hostnameRegion = z.enum(['eu']).nullable();
export type HostnameRegion = z.infer<typeof hostnameRegion>;

/**
 * Where a hostname is in its provisioning lifecycle (§4.2).
 *
 * Custom domains ride Cloudflare for SaaS, so a hostname is not a string somebody
 * sets — it is DNS validation and certificate issuance, which take time and can
 * fail. Treating it as a column would make "the domain does not work yet" and "the
 * domain is broken" the same state.
 *
 * `pending`   — recorded, nothing asked of Cloudflare yet
 * `verifying` — DNS validation and cert issuance in flight
 * `active`    — serving
 * `failed`    — validation or issuance failed; `note` says why
 */
export const hostnameStatus = z.enum(['pending', 'verifying', 'active', 'failed']);
export type HostnameStatus = z.infer<typeof hostnameStatus>;

/**
 * A DNS record the tenant must publish for Cloudflare for SaaS to validate ownership
 * and route traffic. Two kinds ride the same shape:
 *
 * - `hostname`  — the routing CNAME (`legal.acme.com → edge.substrat.run`). Present as
 *   soon as the custom hostname is created.
 * - `txt`       — a DCV (domain-control-validation) TXT record, when the cert uses TXT
 *   validation (`_cf-custom-hostname.legal.acme.com`). CNAME-validated certs omit it.
 *
 * The dashboard renders these verbatim ("add this record with your DNS provider"), so
 * the shape is exactly name/value/type — what a DNS UI asks for, nothing router- or
 * Cloudflare-specific. `status` mirrors Cloudflare's per-record validation state when
 * known, so a half-validated domain can say *which* record is still missing.
 */
export const dnsRecord = z.object({
  type: z.enum(['hostname', 'txt']),
  /** The record name to create (`legal` or the full `_cf-custom-hostname.legal.acme.com`). */
  name: z.string().min(1),
  /** The record value (`edge.substrat.run`, or the DCV token). */
  value: z.string().min(1),
  /** Cloudflare's validation state for this record, when reported. Null before a poll. */
  status: z.string().nullable().default(null),
});
export type DnsRecord = z.infer<typeof dnsRecord>;

/**
 * A hostname, normalized to lower case.
 *
 * DNS is case-insensitive, so `ACME.example.com` and `acme.example.com` are the same
 * name — and if the map stored them as two rows, the global-uniqueness check would
 * let two different scopes each hold "the same" hostname, and a request would resolve
 * to whichever casing it happened to arrive in. Normalizing in the schema means both
 * adapters inherit it rather than each remembering to.
 *
 * 253 is the maximum length of a fully-qualified domain name.
 */
export const hostname = z.string().min(1).max(253).toLowerCase();

export const hostnameBinding = z.object({
  hostname,
  tenantId,
  scopeId,
  /** Denormalized from the scope, so the router resolves in one read. A registry
   *  id — `<tenantSlug>/<name>` for a builder's vertical, bare for platform. */
  verticalSlug: verticalSlug.nullable(),
  surface: surfaceName,
  region: hostnameRegion,
  status: hostnameStatus,
  /** Why it failed, when it did. Null otherwise. */
  statusNote: z.string().nullable(),
  /**
   * The one hostname a surface redirects to and issues certs for. Exactly one per
   * (scope, surface) may hold it — the rest are aliases.
   */
  canonical: z.boolean(),
  createdAt: instant,
  /**
   * Cloudflare-for-SaaS custom-hostname id (`ch_…`), once issuance has been asked of
   * Cloudflare — the handle the reconcile poll and cert lifecycle read. Null for a
   * platform hostname (it rides the wildcard cert; no per-hostname CF object) and for a
   * custom domain still `pending` (recorded, nothing asked of Cloudflare yet). Added
   * additively (§4.7 issuance): a reader that predates issuance sees null and behaves
   * exactly as before.
   */
  customHostnameId: z.string().nullable().default(null),
  /**
   * The DNS records the tenant must publish, surfaced through the whole lifecycle so
   * "the domain does not work yet" can say *why*. Populated when the custom hostname is
   * created; empty for a platform hostname. See `dnsRecord`.
   */
  validationRecords: z.array(dnsRecord).default([]),
});
export type HostnameBinding = z.infer<typeof hostnameBinding>;

export const bindHostnameInput = hostnameBinding.pick({
  hostname: true,
  tenantId: true,
  scopeId: true,
  surface: true,
  region: true,
  canonical: true,
});
export type BindHostnameInput = z.infer<typeof bindHostnameInput>;

/**
 * How many of a scope's own hostnames a route read carries (#2005). A scope has one per surface
 * plus its custom domains, so this is far above any real one; past it, the hostnames beyond the
 * cap (in name order) count as another scope's — a refused write, never an allowed one.
 */
export const ROUTE_SCOPE_HOSTNAMES_MAX = 50;

/**
 * K-67: the sign-in an app's instance was last delivered (its `substrat:auth`), as the directory
 * records it per scope: the issuer and the app's own client there. The router verifies a person's
 * token on a store call against it, and nothing else. Recorded by the control plane on delivery,
 * behind a setting; never a secret (the client's secret is not recorded).
 */
export const scopeSignIn = z.object({
  issuer: z.string().min(1).max(2048),
  clientId: z.string().min(1).max(512),
});
export type ScopeSignIn = z.infer<typeof scopeSignIn>;

/**
 * What the router needs to dispatch. Deliberately smaller than the full binding: a
 * per-request hot path should read what it uses and nothing else.
 */
export const routeTarget = z.object({
  tenantId,
  scopeId,
  verticalSlug: verticalSlug.nullable(),
  /**
   * The dispatch script the scope's bound version deploys as (orchestration.md §5.4) —
   * what the router hands to `env.DISPATCH.get(...)`. Null when the scope has no bound
   * version, in which case the router has nothing to dispatch and answers 502.
   * Resolved by the directory read (a join scope → version), so the hot path stays one
   * DO call.
   */
  deploymentRef: z.string().min(1).nullable(),
  surface: surfaceName,
  region: hostnameRegion,
  /**
   * The DECLARED outbound surface of the code this dispatch will run (#303, D-46) — the
   * `outbound` list from the manifest of the version the resolved script serves, joined in
   * the same directory read. The router hands it to the egress worker as a dispatch
   * parameter; it never inspects it. `null` = that version predates the declaration
   * (pushed by a pre-#303 CLI), which the egress worker treats as unenforced-but-metered.
   * Defaulted so a resolver that predates this field still parses.
   */
  outboundHosts: z.array(z.string()).nullable().default(null),
  /**
   * The public read the same version declares (D-86), from the same manifest in the same read: the
   * most bytes one read may carry. The router hands it to the egress worker beside `outboundHosts`,
   * which admits a request to an undeclared host as a public read only with it. Null = none, which
   * is also what a resolver that predates the field parses to: undeclared hosts stay refused.
   */
  publicRead: z.object({ maxBytes: z.number() }).nullable().default(null),
  /**
   * The declared outgoing PEER calls of the code this dispatch will run (#1706) — the
   * `calls` list from the same manifest `outboundHosts` comes from, joined in the same
   * directory read. The router hands it to the egress worker as a dispatch parameter and
   * judges a peer call against it. `null` = a version pushed before the declaration existed,
   * which is unenforced (as a pre-#303 `outbound` is). Defaulted, so a resolver that predates
   * this field still parses.
   */
  calls: z.array(verticalSlug).nullable().default(null),
  /**
   * Scope stores the dispatched version declares (#2207): `{ binding, driver }` from
   * the same manifest. The router hands the list to egress, which is what a store
   * call is judged against. Defaulted to `[]`, so a resolver that predates the
   * field parses, and a store call is refused until a version declares one.
   */
  scopeStores: z.array(z.object({ binding: z.string(), driver: z.string() })).default([]),
  /**
   * Whether the scope is the real install (`isPrimaryScope`, #2005) — false for a fork, a
   * snapshot or a preview of either kind. The router hands it to the egress worker, which
   * refuses a non-primary scope's third-party subrequests: those scopes cause no outbound
   * effects. Defaulted to `true` ONLY so a resolver that predates this field still parses —
   * it fails open for that skew window, exactly as a pre-#303 `outboundHosts: null` does,
   * and every resolver in this repo sets it.
   */
  primary: z.boolean().default(true),
  /**
   * Every active hostname of the resolved scope (#2005), bounded by the directory read — the
   * addresses a non-primary scope may still WRITE to, its sibling surfaces included; to any
   * other platform host it may only read. Defaulted to `[]` for a resolver that predates it,
   * which is the conservative answer: only the hostname the request came in on counts as its own.
   */
  hostnames: z.array(z.string()).default([]),
  /**
   * K-67: the sign-in the directory records for the resolved scope (`scopeSignIn`), or null for
   * none. The router hands it to the egress worker with the dispatch, and a store call carrying a
   * person's token is verified against it; with none, such a call is refused. Defaulted, so a
   * resolver that predates the field parses, and records nothing.
   */
  signIn: scopeSignIn.nullable().default(null),
  /**
   * D-88's serving ceiling: when the hold on the resolved scope's tenant lapses (its payer's hold,
   * written onto every tenant the payer pays for), or null for none. Until then the router answers
   * the request as temporarily unavailable and dispatches nothing; from then it serves again with no
   * write. Defaulted, so a resolver that predates the field parses and holds nobody.
   */
  servingHeldUntil: instant.nullable().default(null),
});
export type RouteTarget = z.infer<typeof routeTarget>;

/**
 * D-88's serving ceiling: what a visitor to a held app is told. Neutral on purpose: the reason is the
 * team's business, and the team sees it in its own views as `serving_held`.
 */
export const SERVING_HELD_DETAIL = 'This app is temporarily unavailable.';

/** D-88: whether a hold that lapses at `until` still holds at `now` (ms). No hold, or a malformed one, holds nothing. */
export function isServingHeld(until: string | null | undefined, now: number): boolean {
  if (!until) return false;
  const at = Date.parse(until);
  return Number.isFinite(at) && at > now;
}

/** D-88: whole seconds until a hold lapses, at least 1, for a `Retry-After` header. */
export function servingHeldRetryAfter(until: string, now: number): number {
  return Math.max(1, Math.ceil((Date.parse(until) - now) / 1000));
}
