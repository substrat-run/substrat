/**
 * The vertical egress worker (#442, #303; control-plane.md §4.7, K-27, D-46).
 *
 * A Workers-for-Platforms **outbound worker** bound to the `substrat-verticals`
 * dispatch namespace. Every `fetch()` a dispatched vertical makes is routed through
 * here before it leaves — Cloudflare invokes this worker in place of the user worker's
 * subrequest (workers-for-platforms/configuration/outbound-workers).
 *
 * It answers two questions per subrequest:
 *
 * 1. **Is the destination ours?** (#442) A vertical calling another vertical's public
 *    `*.substrat.run` API is a **same-zone** subrequest, which never re-enters the router —
 *    it falls through to an origin that isn't there and times out at the edge (522). The
 *    concrete casualty was OIDC: the console worker fetching its issuer's JWKS
 *    522'd, so every valid login 401'd. Platform-bound egress is handed to `env.ROUTER`
 *    (a service binding — a direct in-process call), re-entering resolution + dispatch.
 *    This keeps K-27 intact: the vertical reaches the platform *only through the router*.
 *
 * 1b. **Is the destination the platform's own relay?** (#981) The control plane injects
 *    its own origin into every pushed vertical as `CONTROL_PLANE_URL`, and that origin is
 *    on a DIFFERENT zone from the tenant apps — `console.substrat.net`, not
 *    `*.substrat.run` — so `PLATFORM_BASE_DOMAINS` does not cover it. Without an explicit
 *    exemption, a vertical granted `emailSender` POSTing to `/internal/email/send` is
 *    refused by its own outbound policy the moment it declares one, and a push from the
 *    current CLI declares `outbound: []` by default. The relay is the platform's own
 *    surface reached over the platform's own address, not part of the vertical's outbound
 *    surface, so it can no more be a builder's declaration than the router loopback can.
 *
 *    It is allowed straight through rather than looped through `env.ROUTER`: the relay is
 *    a Custom Domain on the control-plane worker, which a Worker subrequest reaches
 *    directly (the same-zone 522 in (1) is a property of zone *routes*), and the router
 *    resolves tenant hostnames — it would answer 404 for the control plane's own. The
 *    verdict is metered as `relay`, distinct from `platform` and from `allowed`, so the
 *    egress report can still tell a call to us from a call to a third party.
 *
 * 2. **May this vertical call this third party?** (#303, D-46) The router passes the
 *    dispatched version's DECLARED outbound surface — package.json `substrat.outbound`,
 *    carried in the deploy manifest, reviewed at the admit checkpoint — as the
 *    `OUTBOUND_POLICY` dispatch parameter. A declared host passes untouched; an
 *    undeclared one is refused with a body that says exactly what to declare. A version
 *    pushed before the declaration existed carries no list (`hosts: null`) and passes
 *    through unenforced until its next push — but every verdict, including that one, is
 *    metered (D-30: meter, don't bill), so the unenforced tail is visible, not silent.
 *
 * 3. **Does this call ask for a credential?** (#3476, broker RFC §8.2, D-81) Only with
 *    `CREDENTIAL_INJECTION=on`: a request to a declared third-party host that names a credential
 *    by reference has it resolved, checked against its binding and added here, and nowhere else.
 *    Off by default, and off means the reference header is never read (`credential-injection.ts`).
 *
 * 4. **Is it a public read?** (D-86) Only with `PUBLIC_READ=on`: a request to a host the version did
 *    not declare is admitted when the version declares a public read (package.json
 *    `substrat.publicRead`, carried on `OUTBOUND_POLICY`) and the request is one: `GET` or `HEAD`, no
 *    body, a public host by name (contracts' `publicReadRefusal`). Its credentials are dropped both
 *    ways, its body cut off at the version's maximum and its time at the platform's, and it is
 *    metered as `public-read` with its bytes. Each `(tenant, app)` has a daily budget of reads and
 *    bytes (`PUBLIC_READ_BUDGET`); past it a public read is refused with a 429 that says when it opens
 *    again. Off by default, and off means every undeclared host is refused as before, whatever the
 *    version declares (`publicReadAsked`).
 *
 * Deliberately transparent on the allowed path: verticals need no SDK, no special
 * client, no code change — a plain `fetch('https://api.example.com/…')` just works once
 * declared.
 *
 * The declared surface bounds where a request LANDS, not only where it starts (#2011): this
 * worker never follows a redirect itself, so every hop comes back through here (`passThrough`). A
 * public read is the one exception: the platform follows its chain itself, judging every hop, and
 * stops it after `PUBLIC_READ_MAX_REDIRECTS` (D-86).
 *
 * Honest limits (self-serve-deploy.md §4.2): Cloudflare outbound workers do not
 * intercept subrequests made from inside Durable Objects, so a DO-originated fetch
 * bypasses this policy today — worker-context egress is what is actually policed. The
 * flip side is free: attaching an outbound worker disables raw TCP `connect()` for
 * every dispatched script, so sockets are closed entirely.
 *
 * That limit is about ENFORCEMENT only, and the distinction is load-bearing (D-58): a
 * DO-originated fetch is not refused here, but it IS traced — Workers automatic tracing
 * emits a `fetch` span with `url.full`/`server.address` from inside the DO — so the
 * control plane's egress report (#859) surfaces it as undeclared drift after the fact.
 * Nothing in this worker changes because of that; it is recorded here so the comment is
 * not read as "DO egress cannot be seen", which is how a true limit acquired a false
 * corollary in D-46.
 */

import {
  CONNECTOR_SCRIPT_PREFIX,
  CONNECTOR_SEND_NONCE_CONSUME_PATH,
  CONNECTOR_LANDING_HEADER,
  CONNECTOR_LANDING_INVOKE_PATH,
  CONNECTOR_LANDING_UPLOAD_PATH,
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  CONNECTOR_LANDING_INVOKE_MAX_BYTES,
  isConnectorPlatformHost,
  CREDENTIAL_REF_HEADER,
  errorCode,
  isMcpLineHost,
  isPeerCallHost,
  isPublicReadLineHost,
  isPlatformStoreCode,
  isStoreCallHost,
  storeCallRequest,
  isPlatformHost,
  matchesOutboundHost,
  parsePlatformBaseDomains,
  peerCallRequest,
  PARENT_REQUEST_ID_HEADER,
  parentRequestIdOf,
  parseTraceparent,
  TRACEPARENT_HEADER,
  PLATFORM_STORE_CODE,
  PROBLEM_CATALOG,
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  PUBLIC_READ_DROPPED_REQUEST_HEADERS,
  PUBLIC_READ_DROPPED_RESPONSE_HEADERS,
  PUBLIC_READ_MAX_BYTES_CEILING,
  PUBLIC_READ_MAX_REDIRECTS,
  PUBLIC_READ_TIMEOUT_MS,
  PUBLIC_READ_URL_HEADER,
  publicReadHttpsRefusal,
  publicReadLineTarget,
  publicReadRedirect,
  publicReadRefusal,
  EGRESS_GATE_HOST_FLOOR,
  gateHostState,
  RELAY_CALLER_HEADER,
  substratError,
  tenantAddress,
  withoutEdgeHeaders,
  toProblem,
  typedHostRefusal,
  type ErrorCode,
  type PlatformHostBuild,
  type Problem,
  type StoreResponse,
} from '@substrat-run/contracts';
import { EGRESS_MUST_GATE_HEADER, type EgressTenantPolicy } from '@substrat-run/contracts/egress-gate';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { CREDENTIAL_ANSWER_WITHHELD, inject, injectionReference, resolutionCallerOf, type InjectionEnv } from './credential-injection.js';
import type { EgressRateEnv } from './egress-rate.js';
import { GATED_CALLER_HEADER, GATED_FENCE_VAR } from './gated-caller.js';
import { admitOnBudget, budgetLimitsOf, settleOnBudget, spentDetail } from './public-read-budget.js';

/** D-86: the budget object, exported from the entry so wrangler can bind it as `PUBLIC_READ_BUDGET`. */
export { PublicReadBudget } from './public-read-budget.js';

/** What the router passes per dispatch (its `OutboundPolicy` — one shape, two ends). */
export interface OutboundPolicy {
  /** The dispatched vertical's slug — meter attribution and refusal messages. */
  slug: string | null;
  /** The tenant the request was dispatched for — meter attribution only. */
  tenant: string;
  /** The declared outbound surface of the version the script serves. `null` = a
   *  pre-#303 manifest: unenforced (metered only) until the vertical's next push. */
  hosts: string[] | null;
  /**
   * D-86: the public read the version declares — the most bytes one read may carry. Absent or null
   * (a router that predates it, a peer or connector dispatch, a version that declares none): a host
   * `hosts` does not name is refused, as before.
   */
  publicRead?: { maxBytes: number } | null;
  /**
   * #1706: the rest of the caller's identity on a peer call — the scope this dispatch
   * serves, the peer calls its code declared (`substrat.calls`; `null` = a version pushed
   * before the declaration), and how deep a chain of peer calls it already sits in. Set by
   * the router at dispatch, like everything else here, so a script cannot change who it is.
   * Optional so an older router's dispatch still parses — a peer call then has no identity
   * and is refused, which is the safe direction.
   */
  scope?: string;
  /**
   * #3476: the one connection a connection-level connector call is made for, beside an empty `scope`.
   * Credential injection alone reads it. Absent (a router that predates it): such a call names no
   * caller to inject for, and is refused.
   */
  connection?: string;
  /**
   * #3476: beside an empty `scope` and no `connection`, the credential a person typed, sealed by the
   * control plane, for the call that tries it. Credential injection alone reads it, to hand it back to
   * the control plane, which alone can open it.
   */
  candidate?: string;
  /**
   * #4846: the host of the address one connection's customer typed in, on the dispatch made for that
   * connection alone. Admitted beside `hosts` by `typedHostRefusal` and metered as `connection`.
   * Absent (a router that predates it, and every other dispatch): nothing changes.
   */
  connectionHost?: string;
  /**
   * D-91: on a connector's call into a release that runs on the platform's host, the host build the directory
   * records for it and the team's own egress policy for the app, both written by the control plane. Such a call
   * goes through the gate first (`connector-gate.ts`). Absent on every other dispatch, and on a connector's call into a script of the app's own, which the fence judges as before.
   */
  hostRelease?: { digest: string; egressPolicy: unknown };
  calls?: string[] | null;
  /** Scope stores the dispatched version declares (#2207). Absent refuses a store call. */
  stores?: { binding: string; driver: string }[] | null;
  depth?: number;
  /** D-96 (#3436): the install whose call this dispatch serves, on a call made for a person. Passed to the router unread. */
  serving?: { vertical: string; scopeId: string };
  /**
   * #2005: whether that scope is the real install. `false` — a fork, a snapshot or a preview
   * of either kind — refuses every third-party subrequest: those scopes cause no outbound
   * effects. Absent (a router that predates the field) passes as before, the same
   * fail-open-on-plumbing posture as a missing policy; once the router sends it, `false` is
   * enforced. The platform loopback and the relay are not third parties and still pass.
   */
  primary?: boolean;
  /**
   * #2005: the hostname the dispatch serves, set by the router beside `primary` — the scope's
   * own address. A non-primary scope may write to it; to every other platform host it may
   * only read (GET, HEAD, OPTIONS).
   */
  hostname?: string;
  /**
   * #2005: every active hostname of the same scope — its sibling surfaces, which are its own
   * too. Absent (a router that predates it) means only `hostname` counts.
   */
  hostnames?: string[];
  /**
   * K-67: the sign-in the directory records for the scope, which the router resolved with the
   * route. Passed back to the router with a store call, where a person's token is verified against
   * it. Absent (a router that predates it) or null, a call naming a person is refused.
   */
  signIn?: { issuer: string; clientId: string } | null;
  /**
   * B5: the deployment the router dispatched, set beside `stores`. Passed back with a store call, so
   * the router can ask that deployment's scope whether the call's proof is live. Absent (a router that
   * predates it): passed on as null, and a router asking refuses the call.
   */
  deploymentRef?: string | null;
}

export interface Env extends InjectionEnv, EgressRateEnv {
  /**
   * The router's PEER entrypoint (#1706) — `substrat-router`'s `PeerCalls` class, bound with
   * `entrypoint`. A peer call is not an HTTP forward: what crosses is the CALLER, which the
   * router set as this dispatch's parameters, plus the target and operation from the body.
   * Absent (an older environment) ⇒ every peer call is refused, never passed through: an
   * address nobody routes must not become a request to the internet.
   */
  // `unknown` on both arguments deliberately: the router PARSES them (`peerCaller`,
  // `peerCallRequest`), so this worker cannot be the place that decides a caller is valid.
  /** #2192: `context` carries the calling request's id; a router that predates it ignores it. */
  /**
   * #3360: `mcp` is the internal MCP line on the same entrypoint — the caller as `invoke` takes it,
   * and the master's request, answered with the target's response. Optional, because a router that
   * predates it has no such method; the call then fails and is answered `unavailable`.
   */
  PEER_CALLS?: {
    invoke(caller: unknown, request: unknown, context?: unknown): Promise<PeerCallOutcome>;
    mcp?(caller: unknown, request: Request): Promise<Response>;
    /**
     * D-91: the directory's word on the caller a platform exit named on a call through the egress gate
     * (`trustedGatedCall`). Optional, because a router that predates it has no such method: the call is
     * then refused.
     */
    gatedCaller?(ask: { tenantId: string; scopeId: string; app: string }): Promise<GatedConfirmation>;
  };
  /**
   * The router's scope-store entrypoint (#2207). Same shape as `PEER_CALLS`: the
   * caller is this dispatch's parameters, and the body names only the call.
   */
  /** #3368: `context` carries the call's `traceparent`; a router that predates it ignores it. */
  STORE_CALLS?: { invoke(caller: unknown, request: unknown, context?: unknown): Promise<StoreCallOutcome> };
  /**
   * connector-scripts.md §5.2: the control plane's `ConnectorSendNonceCalls` entrypoint, which consumes a
   * send's nonce in the connection's own state. The caller is this dispatch's policy, which the router set
   * and the script cannot change. Absent (it is bound in no environment yet): every consume is refused
   * `unavailable`, so a script's door sends nothing.
   */
  CONNECTOR_NONCES?: { consume(caller: unknown, ask: unknown): Promise<unknown> };
  /**
   * connector-scripts.md §5.1: the router's `ConnectorLandings` entrypoint, which verifies the door a
   * reconcile carries (the envelope the router signed) against this dispatch's policy and hands the
   * landing on to the control plane. Absent (bound in no environment yet): every landing is `unavailable`.
   */
  CONNECTOR_LANDINGS?: {
    land(caller: unknown, token: { envelope: string | null; signature: string | null }, landing: unknown, bytes?: Uint8Array): Promise<unknown>;
  };
  /**
   * The control plane's `RelayGateway` entrypoint — the relay, reached with the caller this
   * dispatch was made for (see `relay`). Absent (an environment deployed before it) ⇒ relay
   * calls go out over the public origin with no identity, as they did before.
   */
  RELAY?: Fetcher;
  /**
   * The environment-wide router, as a service binding (→ `substrat-router`). Platform-bound
   * egress is handed here as a direct in-process call; the router resolves the destination
   * hostname and dispatches, exactly as it would a public request. Distinct from a *route*:
   * this worker has no public hostname of its own — it is only ever reached as the namespace's
   * outbound worker.
   */
  ROUTER: Fetcher;
  /**
   * Comma-separated base domains that ARE the platform (e.g. `"substrat.run"`). A destination
   * whose hostname equals or is a subdomain of one of these is another app on our own zone and
   * must be dispatched by the router; anything else is the outside world. Same var and parsing
   * the control plane uses to classify a hostname (`apps/control-plane/src/worker.ts`), so the
   * two agree on what "platform" means. Absent ⇒ nothing is platform, so everything passes
   * through — a safe default that never misroutes external traffic into the router.
   */
  PLATFORM_BASE_DOMAINS?: string;
  /**
   * The control plane's own public origin (e.g. `https://console.substrat.net`) — the same
   * `PLATFORM_CP_URL` var the control plane injects into every pushed vertical as
   * `CONTROL_PLANE_URL` (#303). Set here so this worker knows the one non-`substrat.run`
   * host that is still ours, and does not refuse a vertical's call to the relay it was
   * handed the address of (#981). Only the HOSTNAME is compared; the scheme and path are
   * the relay's own concern. Absent ⇒ no relay exemption, and a vertical with a declared
   * surface is refused as before — the same fail-open-on-plumbing choice `OUTBOUND_POLICY`
   * makes, inverted, because a missing var must never silently widen a policy.
   */
  PLATFORM_CP_URL?: string;
  /**
   * #4846: every domain of the platform's own, comma-separated, which a typed address may never name.
   * Wider than `PLATFORM_BASE_DOMAINS`, which says what the router serves: the console's domain is the
   * platform's too. Unset or empty: no typed address is reached at all.
   */
  SUBSTRAT_PLATFORM_DOMAINS?: string;
  /**
   * The per-dispatch outbound policy (#303, D-46) — NOT a deploy-time var: the router sets
   * it on every `DISPATCH.get(…, { outbound: { OUTBOUND_POLICY } })`, and the dispatch
   * binding's `parameters` list is what lets it land here. Absent when the dispatcher
   * passed none (an older router): everything passes through unenforced, exactly like a
   * pre-#303 manifest, because a policy that can be dropped by config must fail open on
   * the platform's own plumbing and closed only on what a builder actually declared.
   */
  OUTBOUND_POLICY?: OutboundPolicy;
  /**
   * D-91: the trusted half of the gate path (`trustedGatedCall`). Anything but `on`: every call through
   * the gate is refused as today. Even `on` trusts only a release whose upload marked it `isolated` with a
   * platform host build this deployment trusts (`fenceGatedCall`), and only a caller the directory
   * confirms. Set in no environment.
   */
  GATED_FENCE?: string;
  /**
   * D-86: who may make a public read, beside declaring one. `on`: every app. `apps` (#4880): only the
   * apps `PUBLIC_READ_APPS` names, over https on every hop. Anything else, or absent: nobody, and a
   * host the version did not declare is refused whatever it declares.
   */
  PUBLIC_READ?: string;
  /**
   * #4880: with `PUBLIC_READ=apps`, the slugs of the apps that may, comma-separated. Compared whole to
   * the slug the router dispatched, which a script cannot change. Unset or empty names nobody.
   */
  PUBLIC_READ_APPS?: string;
  /** How long one public read may take, when shorter than the platform's limit, which it never extends. */
  PUBLIC_READ_TIMEOUT_MS?: string;
  /**
   * D-86: the daily budget of public reads, one object per `(tenant, app)` (`PublicReadBudget`).
   * Unbound with `PUBLIC_READ=on`: every public read is refused, never sent unbudgeted.
   */
  PUBLIC_READ_BUDGET?: DurableObjectNamespace;
  /** D-86: the reads one `(tenant, app)` may make in a UTC day. Unset: the platform's default. */
  PUBLIC_READ_DAILY_REQUESTS?: string;
  /** D-86: the bytes those reads may carry in a UTC day. Unset: the platform's default. */
  PUBLIC_READ_DAILY_BYTES?: string;
  /**
   * Per-subrequest egress metering (D-30: meter, don't bill): one datapoint per decision,
   * index = vertical slug. This is the observability that makes the unenforced tail
   * (pre-#303 versions) and any refusal spike visible without reading logs. Optional —
   * metering must never fail a request, and dev/test runs without the dataset.
   */
  ANALYTICS?: AnalyticsEngineDataset;
}

/** The methods a non-primary scope may send to another app on the platform (#2005): reads. */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Whether `hostname` is one of the dispatched scope's own addresses (#2005). DNS ignores case. */
function isOwnHost(hostname: string, policy: OutboundPolicy): boolean {
  const h = hostname.toLowerCase();
  return [policy.hostname, ...(policy.hostnames ?? [])].some((own) => own?.toLowerCase() === h);
}

/**
 * Send a request this worker allowed, WITHOUT following a redirect (#2011, #2005).
 *
 * A redirect this worker followed would be its own subrequest, which nothing polices: an allowed
 * host answering 3xx would carry the request past the declared surface, and a copy's request past
 * the inert rule. So every allowed request leaves with `redirect: 'manual'`, installs and copies
 * alike, and the 3xx goes back to the vertical. Its own `fetch` follows it when it asked to —
 * the runtime does that on the caller's side, and the request to the new location is a new
 * subrequest that comes through this worker again and meets the same rules. A vertical that
 * follows redirects sees the same response, `url` and `redirected` it always did; only a hop
 * the policy refuses ends differently, in the same 403 a direct call there would meet.
 *
 * workerd already hands this worker an incoming request whose mode is `manual`, whatever the
 * vertical asked for, so forwarding it as it came did not follow either — but that was a property
 * of the runtime, not a decision made here, and any request rebuilt from parts defaults to
 * `follow`. Setting it is what makes it one; `redirect.workerd.test.ts` holds it end to end.
 *
 * The 3xx is metered as a `redirect` beside the verdict that let the request out, carrying
 * where it pointed, so a refusal of a host the vertical never named can be traced to the
 * allowed host that sent it there.
 */
async function passThrough(
  send: (request: Request) => Promise<Response>,
  request: Request,
  hostname: string,
  env: Env,
): Promise<Response> {
  const response = await send(new Request(request, { redirect: 'manual' }));
  const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
  if (location !== null) meter(env, hostname, 'redirect', locationHost(location, request.url));
  // #2192: the refusal mark is the platform's alone, so a destination's own copy never reaches the
  // vertical — it would make the destination's answer read as the platform's refusal.
  if (!response.headers.has(EGRESS_HEADER) || response.status === 101) return response;
  const unmarked = new Response(response.body, response);
  unmarked.headers.delete(EGRESS_HEADER);
  return unmarked;
}

/**
 * Hand a call to the platform relay, saying who made it.
 *
 * The relay's own authentication says a platform script is calling, not which vertical, so
 * on its own it cannot tell one vertical from another. The caller travels instead as
 * the dispatch parameters the router set (`OUTBOUND_POLICY`), into the control plane's
 * `RelayGateway` entrypoint, which only a binding like `RELAY` can reach.
 *
 * Any caller header the script put on its own request is dropped first, on both paths: the
 * gateway must only ever see the one written here. Without the binding, or without a scope in
 * the policy (a router that predates #1706), the call goes out over the public origin as it
 * always has, carrying no identity, and the relay treats it as unproven.
 */
async function relay(request: Request, hostname: string, env: Env): Promise<Response> {
  const forwarded = new Request(request, { redirect: 'manual' });
  withoutEdgeHeaders(forwarded.headers);
  forwarded.headers.delete(RELAY_CALLER_HEADER);
  const policy = env.OUTBOUND_POLICY;
  if (!env.RELAY || !policy?.slug || !policy.scope) {
    return passThrough((r) => fetch(r), forwarded, hostname, env);
  }
  forwarded.headers.set(
    RELAY_CALLER_HEADER,
    JSON.stringify({ vertical: policy.slug, tenantId: policy.tenant, scopeId: policy.scope }),
  );
  const gateway = env.RELAY;
  return passThrough((r) => gateway.fetch(r), forwarded, hostname, env);
}

/**
 * The request as the router is to count it. A call over this binding is counted by the address
 * it carries, so the edge's headers come off and the address is the tenant the router dispatched
 * the script for (`tenantAddress`): one count per calling tenant at the destination. A call with
 * no tenant in its policy carries no address.
 */
async function countedAsCaller(request: Request, env: Env): Promise<Request> {
  const counted = new Request(request);
  withoutEdgeHeaders(counted.headers, { keepForwardedOrigin: true });
  const tenant = env.OUTBOUND_POLICY?.tenant;
  if (tenant) counted.headers.set('cf-connecting-ip', await tenantAddress(tenant));
  return counted;
}

/** The host a `Location` points at, resolved against the request it answers; `''` when unparseable. */
function locationHost(location: string, base: string): string {
  try {
    return new URL(location, base).hostname;
  } catch {
    return '';
  }
}

/** The platform base domains this deployment mints under, from the shared reader (#973). */
const baseDomains = (env: Env): string[] => parsePlatformBaseDomains(env.PLATFORM_BASE_DOMAINS);

/**
 * The platform relay's hostname, from `PLATFORM_CP_URL` (#981). Unparseable or unset ⇒
 * `null`, i.e. no exemption: a misconfigured var must read as "we have no relay", never as
 * a host that matches everything.
 */
function relayHost(env: Env): string | null {
  const raw = env.PLATFORM_CP_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** The response header that says the PLATFORM refused a subrequest, not the destination. A
 *  vertical's code sees a bare 403 either way; this is what tells them apart (#2192). */
const EGRESS_HEADER = 'x-substrat-egress';
/** The mark alone, for another module of this worker: an entry exports functions, never a constant. */
export const refusedMark = (): Record<string, string> => ({ [EGRESS_HEADER]: 'refused' });

/**
 * This worker's own refusals, as RFC 9457 problem documents (#113): the media type is the
 * contract, and the deprecated `error` duplicate rides along (`toProblem` and
 * `problemForStatus` emit it), so a reader of `error` keeps working. `carried` is what a body
 * answered beside the sentence before #113, kept so the body stays a superset of what it was.
 */
export function problemResponse(
  body: Problem,
  headers: Readonly<Record<string, string>> = {},
  carried?: Readonly<Record<string, unknown>>,
): Response {
  return new Response(JSON.stringify(carried ? { ...body, ...carried } : body), {
    status: body.status,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE, ...headers },
  });
}

/** A refusal this worker decided, by its code: the status follows from the catalog. */
export const byCode = (code: ErrorCode, detail: string): Problem => toProblem(substratError(code, detail));

/**
 * The router's refusal of a peer call, relayed. By the router's code only when the catalog
 * answers that code at the status the router chose, so the status never moves; otherwise
 * `about:blank` by the status. That is the router's `refused`, a target's own refusal relayed
 * verbatim (it may have been a `permission_denied`, so no code is invented for it), and its
 * `unavailable` at 502.
 */
function relayedProblem(status: number, code: string, message: string): Problem {
  const known = errorCode.safeParse(code);
  return known.success && PROBLEM_CATALOG[known.data].status === status
    ? byCode(known.data, message)
    : problemForStatus(status, message);
}

/**
 * The one refusal a vertical's subrequest meets: meters the verdict, logs it, and answers 403
 * with what was refused, for whom and why. The `x-substrat-egress: refused` header marks it as
 * the platform's, and the `console.warn` puts it in Workers Logs, where a bare 403 from a
 * destination would never be (#2192). The policy carries no version, so the line names the
 * vertical and tenant but not the version.
 *
 * A `forbidden` problem (#113). `error` keeps the short `outbound refused` it always carried
 * rather than duplicating `detail`: this body had both members, with these values, before
 * problem documents, and a vertical may match on it. `host` and `vertical` ride beside it.
 */
export function outboundRefused(
  env: Env,
  verdict: 'refused' | 'inert',
  hostname: string,
  slug: string | null,
  detail: string,
): Response {
  meter(env, hostname, verdict);
  logRefusal(env, verdict, hostname, slug);
  return problemResponse(
    byCode('forbidden', detail),
    { [EGRESS_HEADER]: 'refused' },
    { error: 'outbound refused', host: hostname, vertical: slug },
  );
}

/** Why an app on this host build sends nothing through the gate, and what its developer does about it. */
export function hostRefusal(state: 'revoked' | 'too-old' | 'unknown'): string {
  const host = '@substrat-run/platform-host';
  const [why, want] =
    state === 'too-old' ? [`its version of ${host} is older than ${EGRESS_GATE_HOST_FLOOR}`, `version ${EGRESS_GATE_HOST_FLOOR} or later`]
    : state === 'revoked' ? [`its version of ${host} was withdrawn`, 'the newest version']
    : [`its build of ${host} is not one this platform has published`, 'a published version'];
  return `this app's calls to other hosts are not sent, because ${why}. Set ${host} to ${want} in the app's package.json, install, and push the app again`;
}

/** The structured `egress.refused` line; `verdict` tells the refusals apart (`peer` is a peer
 *  call refused for carrying no caller identity — already metered as `peer`, so not again). */
function logRefusal(
  env: Env,
  verdict: 'refused' | 'inert' | 'peer' | 'mcp-line' | 'credential' | 'capped' | 'budget' | 'unbudgeted',
  hostname: string,
  slug: string | null,
): void {
  console.warn(
    JSON.stringify({
      event: 'egress.refused',
      verdict,
      host: hostname,
      vertical: slug,
      tenant: env.OUTBOUND_POLICY?.tenant ?? null,
    }),
  );
}

/**
 * A request that asked for a credential and was refused it (#3476): metered and logged as
 * `credential`, marked as the platform's like every refusal here. Never the value; the request is
 * not sent.
 */
function credentialRefused(env: Env, hostname: string, problem: Problem): Response {
  const slug = env.OUTBOUND_POLICY?.slug ?? null;
  meter(env, hostname, 'credential');
  logRefusal(env, 'credential', hostname, slug);
  return problemResponse(problem, { [EGRESS_HEADER]: 'refused' }, { error: 'credential refused', host: hostname, vertical: slug });
}

/** Resolve, check the binding, inject, send (#3476). Only reached with injection on and a declared host. */
async function injectAndSend(request: Request, hostname: string, reference: string, env: Env): Promise<Response> {
  const injected = await inject(request, hostname, reference, resolutionCallerOf(env.OUTBOUND_POLICY), env);
  if (!injected.ok) {
    const problem = 'code' in injected ? byCode(injected.code, injected.detail) : problemForStatus(injected.status, injected.detail);
    return credentialRefused(env, hostname, problem);
  }
  meter(env, hostname, 'injected');
  const response = await passThrough((r) => fetch(r), injected.request, hostname, env);
  const shown = injected.screen ? await injected.screen(response) : response;
  // `forbidden`, not `unavailable`: the same call again would sign in again, and be withheld again.
  return shown ?? credentialRefused(env, hostname, byCode('forbidden', CREDENTIAL_ANSWER_WITHHELD));
}

/**
 * A request to the address this call's customer typed in (#4846), sent or refused by the rule that
 * judged it when it was saved. The host came with this one dispatch, so nothing here outlives the
 * call. A redirect goes back to the app like any other, and its next hop is judged as a new request.
 * No credential is injected: a field's binding names hosts the version declares (D-81), never this one.
 */
async function typedHost(request: Request, hostname: string, policy: OutboundPolicy, reference: string | null, env: Env): Promise<Response> {
  const refusal = typedHostRefusal(new URL(request.url), parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS));
  if (refusal !== null) return outboundRefused(env, 'refused', hostname, policy.slug, `${refusal} (#4846).`);
  if (reference !== null) {
    return credentialRefused(
      env,
      hostname,
      byCode('forbidden', `a credential is injected only into a call to a host the version declares, and '${hostname}' is the address this connection's customer typed in (#4846)`),
    );
  }
  meter(env, hostname, 'connection');
  return countBytes(await passThrough((r) => fetch(r), request, hostname, env), hostname, env);
}

/**
 * The bytes a connection's answer carried, for the connection's meter (§4.14 of the source-item RFC: a
 * `process` call is the connection's traffic, like a sweep). One `connection-bytes` datapoint, written once
 * when the body ends, is cut short by the app, or breaks, with the bytes that went through by then in its
 * one double; none for an answer with no body. The request's own `connection` datapoint is written before
 * it leaves and is not touched, so an app that never reads the body still counts as a request. The body
 * itself passes unchanged, a chunk at a time, held no longer than the app asks for it.
 */
function countBytes(response: Response, hostname: string, env: Env): Response {
  if (response.body === null || response.status === 101) return response;
  const declared = announcedLength(response.headers);
  const encoded = (response.headers.get('content-encoding') ?? 'identity').trim().toLowerCase() !== 'identity';
  const length = encoded ? null : declared;
  const chunks = chunksOf(response.body);
  let bytes = 0;
  let metered = false;
  const done = (): void => {
    if (metered) return;
    metered = true;
    if (bytes > 0) meter(env, hostname, 'connection-bytes', undefined, bytes);
  };
  const counted = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let next: { done: boolean; value?: Uint8Array };
        try {
          next = await chunks.read();
        } catch (e) {
          done();
          controller.error(e);
          return;
        }
        if (next.done || next.value === undefined) {
          done();
          controller.close();
          return;
        }
        bytes += next.value.byteLength;
        controller.enqueue(next.value);
      },
      async cancel(reason) {
        done();
        await chunks.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  const headers = new Headers(response.headers);
  if (length === null) headers.delete('content-length');
  return new Response(counted.pipeThrough(length === null ? new IdentityTransformStream() : new FixedLengthStream(length)), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

type PublicReadPolicy = OutboundPolicy & { publicRead: { maxBytes: number } };

/** Whether this dispatch may make a public read (D-86): the switch admits its app, and the version declares one. */
function publicReadAsked(env: Env, policy: OutboundPolicy | undefined): policy is PublicReadPolicy {
  if (typeof policy?.publicRead?.maxBytes !== 'number') return false;
  if (env.PUBLIC_READ === 'on') return true;
  const apps = (env.PUBLIC_READ_APPS ?? '').split(',').map((a) => a.trim());
  return env.PUBLIC_READ === 'apps' && !!policy.slug && apps.includes(policy.slug);
}

/** The time limit of one public read: the platform's, or the shorter one a deployment sets. */
export function publicReadTimeoutMs(env: Pick<Env, 'PUBLIC_READ_TIMEOUT_MS'>): number {
  const ms = Number(env.PUBLIC_READ_TIMEOUT_MS);
  return Number.isSafeInteger(ms) && ms > 0 ? Math.min(ms, PUBLIC_READ_TIMEOUT_MS) : PUBLIC_READ_TIMEOUT_MS;
}

/**
 * A request to the public-read line (#4880, contracts' `public-read-line.ts`): the address it names is
 * read as a public read over https, even where the version declares its host. Metered and refused under
 * the target's host, and no refusal or line repeats the address itself.
 */
async function publicReadLineCall(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const policy = env.OUTBOUND_POLICY;
  const target = publicReadLineTarget(
    { method: request.method, hasBody: request.body !== null, target: request.headers.get(PUBLIC_READ_URL_HEADER) },
    publicReadDomains(env),
  );
  const host = 'url' in target ? new URL(target.url).hostname : new URL(request.url).hostname;
  const refuse = (verdict: 'refused' | 'inert', detail: string) => outboundRefused(env, verdict, host, policy?.slug ?? null, detail);
  if (policy?.primary === false) {
    return refuse('inert', 'this scope is a preview or a fork, and those cause no outbound effects: a public read is refused (#2005).');
  }
  if (!publicReadAsked(env, policy)) {
    return refuse('refused', 'this app may not make a public read here: its version declares package.json substrat.publicRead, and the platform enables the app (D-86).');
  }
  if ('refusal' in target) return refuse('refused', `this is not a public read: ${target.refusal} (D-86).`);
  const headers = new Headers(request.headers);
  // The file as its host stores it, so its length is the one announced, unless the app asks otherwise.
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity');
  return publicRead({ method: request.method, url: target.url, headers }, policy, true, env, ctx);
}

/** The hosts a public read never reaches: the platform's own domains, and the relay's. */
function publicReadDomains(env: Env): string[] {
  const own = relayHost(env);
  return [...baseDomains(env), ...parsePlatformBaseDomains(env.SUBSTRAT_PLATFORM_DOMAINS), ...(own ? [own] : [])];
}

/**
 * A public read (D-86): a request to a host the version did not declare, admitted only as a read
 * that cannot act as the tenant. Judged by contracts' `publicReadRefusal` against the platform's own
 * domains and the relay's host, so a public read never reaches the platform. Sent without the
 * credentials a header carries. The response loses its cookies, its body is cut off at the version's
 * maximum (at most the platform's) and the whole read at the platform's time limit. One
 * `public-read` datapoint per read carries its bytes, written when the body ends, is cut off
 * (`capped`) or is cancelled; a body nobody reads is counted as far as it went.
 *
 * The platform follows a public read's redirects itself, whatever the vertical asked for (owner
 * decision 2026-12-08): each hop is sent with `redirect: 'manual'`, and a redirect's next hop is
 * judged here by the same rule as a read of its own, whether or not the version declares its host,
 * admitted against the budget and metered (`redirect`, then the hop's `public-read`). At most
 * `PUBLIC_READ_MAX_REDIRECTS` are followed: a response that would send the read on one more is
 * refused, with nothing sent for it. A cap the vertical's `fetch` counted would be one it could opt
 * out of. The vertical sees the answer the chain ended at, under the address it asked for.
 *
 * Each read is admitted against its `(tenant, app)`'s daily budget first (`admitBudget`), reserving
 * its maximum, and the part it did not carry is given back when the datapoint is written.
 *
 * A read that fails before it has an answer is a problem document naming the host alone: the runtime's
 * error is dropped, because an address can be signed and an uncaught one lands in the logs.
 */
async function publicRead(
  request: { readonly method: string; readonly url: string; readonly headers: Headers; readonly body?: ReadableStream | null },
  policy: PublicReadPolicy,
  httpsOnly: boolean,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const hostname = new URL(request.url).hostname;
  const domains = publicReadDomains(env);
  const judge = (url: string, hasBody: boolean): string | null =>
    publicReadRefusal({ method: request.method, url, hasBody }, domains) ?? (httpsOnly ? publicReadHttpsRefusal(url) : null);
  const why = judge(request.url, (request.body ?? null) !== null);
  if (why !== null) {
    return outboundRefused(
      env,
      'refused',
      hostname,
      policy.slug,
      `'${hostname}' is not in this app's declared outbound surface, and this is not a public ` +
        `read: ${why}. Declare the host in package.json substrat.outbound to send anything else (D-86).`,
    );
  }
  const headers = new Headers(request.headers);
  // The platform's own headers go too: an app that forwards its request's would hand them to anybody.
  for (const h of [...headers.keys()]) if (/^(x-)?substrat-/.test(h)) headers.delete(h);
  for (const h of PUBLIC_READ_DROPPED_REQUEST_HEADERS) headers.delete(h);
  // One time limit for the whole chain: it bounds the read, from its first request to its body's end.
  const signal = AbortSignal.timeout(publicReadTimeoutMs(env));
  let url = request.url;
  let host = hostname;
  for (let redirects = 0; ; redirects++) {
    const budget = await admitBudget(host, policy, Math.min(policy.publicRead.maxBytes, PUBLIC_READ_MAX_BYTES_CEILING), env, ctx);
    if (budget instanceof Response) return budget;
    let upstream: Response;
    try {
      upstream = await fetch(url, { method: request.method, headers, redirect: 'manual', signal });
    } catch {
      meter(env, host, 'public-read', undefined, 0);
      await budget.record(0);
      return publicReadFailed(env, host, policy.slug, signal.aborted);
    }
    const next = publicReadRedirect({ status: upstream.status, location: upstream.headers.get('location') }, url);
    if (next === null) return publicReadAnswer(request.method, upstream, host, policy, budget, env);
    // A hop of the chain: its body is never the vertical's, so it carries nothing and is counted as a read of none.
    await upstream.body?.cancel();
    meter(env, host, 'redirect', 'url' in next ? new URL(next.url).hostname : '');
    meter(env, host, 'public-read', undefined, 0);
    // Settled before the next hop is admitted, so the chain never holds its own reservation against itself.
    await budget.record(0);
    const from = host;
    const refuse = (detail: string) =>
      outboundRefused(env, 'refused', from, policy.slug, `'${from}' answered this public read with a redirect, and it is not followed: ${detail} (D-86).`);
    if ('refusal' in next) return refuse(next.refusal);
    if (redirects === PUBLIC_READ_MAX_REDIRECTS) {
      return refuse(`a public read follows at most ${PUBLIC_READ_MAX_REDIRECTS} redirects, and this would be one more`);
    }
    const hop = judge(next.url, false);
    if (hop !== null) return refuse(`its next hop is not a public read: ${hop}`);
    url = next.url;
    host = new URL(url).hostname;
  }
}

/** A public read that got no answer: 504 at its time limit, else 502, saying nothing of the address but its host. */
function publicReadFailed(env: Env, hostname: string, slug: string | null, timedOut: boolean): Response {
  console.warn(
    JSON.stringify({ event: 'egress.failed', reason: timedOut ? 'timeout' : 'unreachable', host: hostname, vertical: slug, tenant: env.OUTBOUND_POLICY?.tenant ?? null }),
  );
  return problemResponse(
    problemForStatus(timedOut ? 504 : 502, timedOut ? `'${hostname}' did not answer this public read within its time limit (D-86)` : `'${hostname}' could not be reached for this public read (D-86)`),
    { [EGRESS_HEADER]: 'failed' },
    { error: 'public read failed', host: hostname, vertical: slug },
  );
}

/** The length a response announces for its body, or null when it names none that can be read. */
function announcedLength(headers: Headers): number | null {
  const raw = headers.get('content-length')?.trim() ?? '';
  return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null;
}

/** How much of a body is held at once: one read's buffer. */
const READ_BYTES = 64 * 1024;

/** A chunk at a time from `body`, into a buffer of `READ_BYTES` where the stream takes one, as workerd's all do. */
function chunksOf(body: ReadableStream<Uint8Array>) {
  let byob: ReadableStreamBYOBReader;
  try {
    byob = body.getReader({ mode: 'byob' });
  } catch {
    const reader = body.getReader();
    return { read: () => reader.read(), cancel: (reason?: unknown) => reader.cancel(reason) };
  }
  return { read: () => byob.read(new Uint8Array(READ_BYTES)), cancel: (reason?: unknown) => byob.cancel(reason) };
}

/**
 * The answer a public read's chain ended at, as the vertical gets it (D-86): its cookies dropped, its
 * body cut off at the read's maximum, and its bytes metered and settled on the budget once it is done.
 *
 * The body is read only as fast as the vertical reads it, one buffer at a time. It is done when it
 * ends, passes the maximum, fails (its host gone, or the time limit) or is cancelled: each is seen
 * here, where a `TransformStream` on workerd is told of no cancel. A body that arrives as it was sent
 * keeps its length, through a `FixedLengthStream`, the only stream whose length the runtime sends, and
 * one that ends short of it fails rather than ending early. An encoded body is decoded on the way, so
 * the length announced for it is dropped.
 */
async function publicReadAnswer(
  method: string,
  upstream: Response,
  hostname: string,
  policy: OutboundPolicy,
  budget: BudgetHold,
  env: Env,
): Promise<Response> {
  const max = budget.reserved;
  const out = new Headers(upstream.headers);
  for (const h of PUBLIC_READ_DROPPED_RESPONSE_HEADERS) out.delete(h);
  out.delete(EGRESS_HEADER);
  // A HEAD, a 1xx, a 204 or a 304 carries no body whatever its content-length says (a HEAD
  // repeats the length the GET would carry), so only a response that can have one is capped.
  const bodiless =
    method.toUpperCase() === 'HEAD' ||
    upstream.body === null ||
    upstream.status < 200 ||
    upstream.status === 204 ||
    upstream.status === 304;
  const declared = announcedLength(upstream.headers);
  if (!bodiless && declared !== null && declared > max) {
    await upstream.body?.cancel();
    meter(env, hostname, 'capped', undefined, 0);
    void budget.record(0);
    logRefusal(env, 'capped', hostname, policy.slug);
    return problemResponse(
      problemForStatus(413, `'${hostname}' answered with ${declared} bytes, past the ${max} this version's public read may carry (D-86)`),
      { [EGRESS_HEADER]: 'refused' },
      { error: 'outbound refused', host: hostname, vertical: policy.slug },
    );
  }
  let bytes = 0;
  let metered = false;
  const done = (verdict: 'public-read' | 'capped'): void => {
    if (metered) return;
    metered = true;
    meter(env, hostname, verdict, undefined, bytes);
    void budget.record(bytes);
  };
  if (bodiless || upstream.body === null) {
    await upstream.body?.cancel();
    done('public-read');
    return new Response(null, { status: upstream.status, statusText: upstream.statusText, headers: out });
  }
  const encoded = (upstream.headers.get('content-encoding') ?? 'identity').trim().toLowerCase() !== 'identity';
  const length = encoded ? null : declared;
  if (length === null) out.delete('content-length');
  const chunks = chunksOf(upstream.body);
  const capped = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let next: { done: boolean; value?: Uint8Array };
        try {
          next = await chunks.read();
        } catch {
          done('public-read');
          controller.error(new Error(`'${hostname}' stopped answering this public read before its body ended (D-86)`));
          return;
        }
        if (next.done || next.value === undefined) {
          done('public-read');
          controller.close();
          return;
        }
        bytes += next.value.byteLength;
        if (bytes > max) {
          done('capped');
          await chunks.cancel().catch(() => {});
          controller.error(new Error(`the public read passed its ${max}-byte maximum (D-86)`));
          return;
        }
        controller.enqueue(next.value);
      },
      async cancel(reason) {
        done('public-read');
        await chunks.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
  // A native stream either way: workerd tells a bare JavaScript one nothing when the app goes away.
  return new Response(capped.pipeThrough(length === null ? new IdentityTransformStream() : new FixedLengthStream(length)), {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  });
}

/** An admitted read's hold on its budget: the bytes it reserved, and the settling once it is done. */
interface BudgetHold {
  /** The most the read may carry: its maximum, within the day's budget. */
  readonly reserved: number;
  /** Settles the read at `bytes`; the promise is for a caller that must see it settled, as a redirect's next hop does. */
  record(bytes: number): Promise<void>;
}

/**
 * Admit one public read against its `(tenant, app)`'s budget for today (D-86), or answer the refusal.
 * Fails closed: no budget bound, no app named, or the budget unreachable refuses the read, because a
 * public read is the one request this worker sends to a host nobody declared.
 *
 * The invocation is held open until the read is settled, from the moment it is admitted: an app that
 * goes away ends it otherwise, before the body's cancel is seen, and its maximum stays counted all day.
 */
async function admitBudget(hostname: string, policy: OutboundPolicy, maxBytes: number, env: Env, ctx?: ExecutionContext): Promise<BudgetHold | Response> {
  const unavailable = (detail: string): Response => {
    meter(env, hostname, 'unbudgeted');
    logRefusal(env, 'unbudgeted', hostname, policy.slug);
    return problemResponse(byCode('unavailable', detail), { [EGRESS_HEADER]: 'refused' }, { error: 'outbound refused', host: hostname, vertical: policy.slug });
  };
  const ns = env.PUBLIC_READ_BUDGET;
  if (!ns) return unavailable('public reads are not available in this environment: the egress worker has no PUBLIC_READ_BUDGET binding to count them against (D-86)');
  if (!policy.slug || !policy.tenant) return unavailable('a public read is counted against its app and tenant, and this dispatch names neither (D-86)');
  const limits = budgetLimitsOf(env);
  const tenant = policy.tenant;
  const app = policy.slug;
  const admission = await admitOnBudget(ns, tenant, app, maxBytes, limits);
  if (admission.kind === 'unreachable') {
    return unavailable('the budget public reads are counted against could not be reached or gave no verdict, so none is sent; try again (D-86)');
  }
  if (admission.kind === 'spent') {
    meter(env, hostname, 'budget');
    logRefusal(env, 'budget', hostname, policy.slug);
    return problemResponse(
      byCode('rate_limited', spentDetail(app, admission, 'A host the version declares in package.json substrat.outbound is not counted against it')),
      { [EGRESS_HEADER]: 'refused', 'retry-after': String(admission.retryAfter) },
      { error: 'outbound refused', host: hostname, vertical: policy.slug },
    );
  }
  const { day, reserved, hold } = admission;
  let settled: (done: Promise<void>) => void = () => {};
  ctx?.waitUntil(new Promise<void>((resolve) => (settled = resolve)));
  return {
    reserved,
    record(bytes) {
      const sent = settleOnBudget(ns, tenant, app, day, hold, bytes);
      settled(sent);
      return sent;
    },
  };
}

/** What the router's peer entrypoint answers. */
type PeerCallOutcome = { ok: true; result: unknown } | { ok: false; status: number; code: string; message: string };

/**
 * What the router's scope-store entrypoint answers: the store's envelope, or the platform's
 * refusal with its rule's code. A router deployed before #2406 sends no `code`.
 */
type StoreCallOutcome =
  | { ok: true; status: number; body: StoreResponse }
  | { ok: false; status: number; code?: string; message: string };

/** Where a subrequest ended up: the verdicts the meter distinguishes. `inert` is a third-party
 *  subrequest refused because the scope is not primary (#2005). `injected` is a declared host's
 *  request sent with a credential the fence added, and `credential` one that asked for a credential
 *  and was refused it (#3476); both only with `CREDENTIAL_INJECTION=on`. `budget` is a public read
 *  refused because its (tenant, app) used today's budget (D-86); `unbudgeted` one refused because no
 *  budget could count it (none bound, no app named, or the budget unreachable or answering no
 *  verdict), so a failure is never read as a spent budget. `connection` is a request to the address
 *  the customer of the call's one connection typed in (#4846). */
type Verdict = 'connector' | 'platform' | 'relay' | 'allowed' | 'unenforced' | 'refused' | 'peer' | 'mcp-line' | 'store' | 'inert' | 'injected' | 'credential' | 'public-read' | 'capped' | 'budget' | 'unbudgeted' | 'connection' | 'connection-bytes';

/** One datapoint per decision — append-only shape, like the router's request meter:
 *  index [slug]; blobs [hostname, verdict, tenant]. A `redirect` is not a verdict but is written
 *  BESIDE the one that let a request out, when the destination answered 3xx (#2011), with a
 *  fourth blob: the host it pointed at. */
function meter(env: Env, hostname: string, verdict: Verdict | 'redirect', to?: string, bytes?: number): void {
  try {
    const blobs = [hostname, verdict, env.OUTBOUND_POLICY?.tenant ?? ''];
    env.ANALYTICS?.writeDataPoint({
      indexes: [env.OUTBOUND_POLICY?.slug ?? ''],
      blobs: to === undefined ? blobs : [...blobs, to],
      // D-86: a public read's datapoint carries the bytes its body carried, as its one double.
      ...(bytes === undefined ? {} : { doubles: [bytes] }),
    });
  } catch {
    // Metering must never fail a request.
  }
}

/**
 * Hand one peer call to the router's entrypoint (#1706).
 *
 * The caller is assembled from the DISPATCH PARAMETERS and nothing else. A dispatch that
 * carries no identity — an older router, or a context that never went through one — is
 * refused here rather than forwarded, because a peer call whose caller cannot be named is
 * exactly what this whole mechanism exists to prevent.
 */
async function peerCall(request: Request, hostname: string, env: Env): Promise<Response> {
  const refuse = (code: ErrorCode, detail: string, headers?: Record<string, string>): Response =>
    problemResponse(byCode(code, detail), headers);
  const policy = env.OUTBOUND_POLICY;
  if (!env.PEER_CALLS) {
    // Name the binding and the worker it belongs on. A refusal that says only "not
    // available" sends whoever reads it looking through a vertical's own code for a bug
    // that is one line of deployment config in a different repo directory.
    return refuse(
      'unavailable',
      'peer calls are not available in this environment: the egress worker ' +
        '(substrat-vertical-egress) has no PEER_CALLS binding to the router\'s PeerCalls ' +
        'entrypoint. Add it to apps/vertical-egress/wrangler.jsonc and redeploy the egress ' +
        'worker (#1706).',
    );
  }
  if (!policy?.slug || !policy.tenant || !policy.scope) {
    // The platform's own decision, so it is marked and logged like an outbound refusal. The
    // router's outcomes below are not: the target's door and the router answer those.
    logRefusal(env, 'peer', hostname, policy?.slug ?? null);
    return refuse(
      'forbidden',
      'peer call refused: this call carries no caller identity. A peer call is made from an ' +
        "app's request handler, through the platform — not from inside a Durable Object, " +
        'and not from a script the router did not dispatch (#1706).',
      { [EGRESS_HEADER]: 'refused' },
    );
  }
  const parsed = peerCallRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return refuse('validation_failed', 'peer call refused: the body names the target app in `vertical`, or a contract in `contract` (D-89), and the `operation` to call (#1706)');
  }
  // #2192: the calling request's id, so the target's line can name it as its parent. The
  // caller's claim, never part of WHO is calling: passed beside the caller, and only as one ULID.
  const parent = parentRequestIdOf(request.headers.get(PARENT_REQUEST_ID_HEADER));
  const context = { ...(parent ? { parentInvocationId: parent } : {}), ...traceContextOf(request) };
  const outcome = await env.PEER_CALLS.invoke(
    {
      vertical: policy.slug,
      tenantId: policy.tenant,
      scopeId: policy.scope,
      calls: policy.calls ?? null,
      depth: policy.depth ?? 0,
      // D-96 (#3436): the router's own word, handed back to it unread.
      ...(policy.serving === undefined ? {} : { serving: policy.serving }),
    },
    parsed.data,
    ...(Object.keys(context).length > 0 ? [context] : []),
  );
  if (!outcome.ok) return problemResponse(relayedProblem(outcome.status, outcome.code, outcome.message));
  return new Response(JSON.stringify({ result: outcome.result ?? null }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Hand one forwarded MCP call to the router's internal line (#3360), over the `PEER_CALLS` binding.
 *
 * The caller is the DISPATCH PARAMETERS, as for a peer call, plus whether the dispatch is the real
 * install. Everything else — whether the target is in the caller's tenant, whether the token is for
 * it — the router decides (`apps/router/src/mcp-line.ts`). The request goes as it came; the answer
 * is the target's response, or the router's refusal, handed back as it is.
 */
async function mcpLine(request: Request, hostname: string, env: Env): Promise<Response> {
  const policy = env.OUTBOUND_POLICY;
  if (!env.PEER_CALLS) {
    return problemResponse(
      byCode('unavailable', 'the MCP line is not available in this environment: the egress worker has no PEER_CALLS binding to the router (#3360)'),
    );
  }
  if (!policy?.slug || !policy.tenant || !policy.scope) {
    logRefusal(env, 'mcp-line', hostname, policy?.slug ?? null);
    return problemResponse(
      byCode('forbidden', "the MCP line refused a call that carries no caller identity: it is made from an app's request handler, through the platform (#3360)"),
      { [EGRESS_HEADER]: 'refused' },
    );
  }
  const caller = {
    vertical: policy.slug,
    tenantId: policy.tenant,
    scopeId: policy.scope,
    depth: policy.depth ?? 0,
    // A router that predates `primary` sends none: the line is refused then, never assumed live.
    primary: policy.primary === true,
  };
  try {
    // Called on the stub itself, never a method taken off it: a binding's stub is a proxy, on which
    // every method exists, and a router that predates this one rejects the call, which lands below.
    if (typeof env.PEER_CALLS.mcp !== 'function') throw new Error('no MCP line on this binding');
    return await env.PEER_CALLS.mcp(caller, request);
  } catch {
    // A router without the method, or one that could not be reached. Not logged: the error can
    // carry the request's own text.
    return problemResponse(byCode('unavailable', 'the MCP line could not be reached in this environment (#3360)'));
  }
}

/**
 * #3368: the trace a platform call was made under — the calling request's `traceparent`, passed
 * beside the caller and never as part of WHO is calling. Only a value that parses as one W3C
 * `traceparent` is handed on; the router continues it under its own span.
 */
function traceContextOf(request: Request): { traceparent?: string } {
  const value = request.headers.get(TRACEPARENT_HEADER);
  return value !== null && parseTraceparent(value) ? { traceparent: value } : {};
}

/**
 * A connector script's line to the platform (connector-scripts.md §5.2): consume the nonce its `send` call
 * carried, before anything is sent. Answered only for a dispatch the router made into a connector script
 * for ONE connection (`slug` a `substrat-connector-*` name, a tenant and a connection on the policy), and
 * the control plane is handed that policy as the caller, never anything the script says about itself.
 * Every refusal is the contract's answer, so the script's door reads one shape.
 */
async function connectorPlatformLine(request: Request, env: Env): Promise<Response> {
  const answer = (body: { ok: true } | { ok: false; reason: string }, status = 200) => Response.json(body, { status });
  const policy = env.OUTBOUND_POLICY;
  if (!policy?.slug?.startsWith(CONNECTOR_SCRIPT_PREFIX) || !policy.tenant || !policy.connection) {
    return answer({ ok: false, reason: 'caller' }, 403);
  }
  const pathname = new URL(request.url).pathname;
  if (request.method === 'POST' && (pathname === CONNECTOR_LANDING_INVOKE_PATH || pathname === CONNECTOR_LANDING_UPLOAD_PATH)) {
    return landingLine(request, env, { script: policy.slug, tenantId: policy.tenant, connectionId: policy.connection }, pathname === CONNECTOR_LANDING_UPLOAD_PATH);
  }
  if (request.method !== 'POST' || pathname !== CONNECTOR_SEND_NONCE_CONSUME_PATH) {
    return answer({ ok: false, reason: 'unknown' }, 404);
  }
  if (!env.CONNECTOR_NONCES) return answer({ ok: false, reason: 'unavailable' }, 503);
  const ask: unknown = await request.json().catch(() => null);
  try {
    const consumed = await env.CONNECTOR_NONCES.consume({ script: policy.slug, tenantId: policy.tenant, connectionId: policy.connection }, ask);
    return Response.json(consumed);
  } catch {
    return answer({ ok: false, reason: 'unavailable' }, 503);
  }
}

/**
 * A body's bytes, counted as they are read, or null as soon as they pass `limit`: the read stops there and
 * the rest is never buffered. An absent body is no bytes.
 */
async function readAtMost(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/**
 * connector-scripts.md §5.1: one landing a script's reconcile makes through its door. An invoke's landing is
 * the body; an upload's is the `x-substrat-landing` header and its bytes the body, read only up to the most
 * one buffered connector upload may carry. The token travels in the K-58 envelope headers, as the router
 * signed it. The router judges the token against `caller`, which is this dispatch's policy.
 */
async function landingLine(request: Request, env: Env, caller: { script: string; tenantId: string; connectionId: string }, upload: boolean): Promise<Response> {
  const refused = (reason: string, status: number) => Response.json({ outcome: 'refused', reason }, { status });
  if (!env.CONNECTOR_LANDINGS) return refused('unavailable', 503);
  let landing: unknown;
  let bytes: Uint8Array | undefined;
  // Either body is bounded: a declared length is held to the limit before anything is read; with none, the read itself is.
  const limit = upload ? CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES : CONNECTOR_LANDING_INVOKE_MAX_BYTES;
  const header = request.headers.get('content-length');
  const declared = header === null ? null : Number(header);
  if (declared !== null && (!Number.isSafeInteger(declared) || declared < 0)) return refused('door', 400);
  if (declared !== null && declared > limit) return refused('door', 413);
  if (upload) {
    try {
      landing = JSON.parse(request.headers.get(CONNECTOR_LANDING_HEADER) ?? 'null');
    } catch {
      return refused('door', 400);
    }
  }
  const read = await readAtMost(request.body, limit);
  if (read === null) return refused('door', 413);
  if (declared !== null && read.byteLength !== declared) return refused('door', 400);
  if (upload) bytes = read;
  else {
    try {
      landing = JSON.parse(new TextDecoder().decode(read));
    } catch {
      landing = null;
    }
  }
  const token = { envelope: request.headers.get(WIRE_ENVELOPE_HEADER), signature: request.headers.get(WIRE_SIGNATURE_HEADER) };
  try {
    return Response.json(await env.CONNECTOR_LANDINGS.land(caller, token, landing, bytes));
  } catch {
    return refused('unavailable', 503);
  }
}

/**
 * Hand one scope-store call to the router (#2207). The caller is the dispatch, not the body.
 * The platform's own answers carry a code reserved to it (#2815), so the vertical can tell
 * them from its store's: the refusing rule's code (#2406), or else `substrat.refused` for a
 * 4xx and `substrat.unavailable` for a 5xx.
 *
 * Every answer here, refusals included, is the strict `storeResponse` envelope (#2209), never a
 * problem document (#113): the scope host reads this hop through the kernel's `callScopeStore`,
 * which parses it with `storeResponse` and answers anything else as `badEnvelope`. It reads the
 * envelope into a `StoreError`, which is the problem.
 */
async function storeCall(request: Request, env: Env): Promise<Response> {
  const problem = (status: number, error: string, ruleCode?: string): Response => {
    const code = ruleCode ?? (status < 500 ? PLATFORM_STORE_CODE.refused : PLATFORM_STORE_CODE.unavailable);
    return new Response(JSON.stringify({ error: { code, status, body: error } }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  const policy = env.OUTBOUND_POLICY;
  if (!env.STORE_CALLS) {
    return problem(503, 'scope stores are not available in this environment: the egress worker has no STORE_CALLS binding');
  }
  if (!policy?.slug || !policy.tenant || !policy.scope) {
    return problem(403, 'store call refused: this call carries no caller identity');
  }
  const parsed = storeCallRequest.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return problem(400, 'store call refused: the body is not a store call');
  }
  if (parsed.data.operation.startsWith('substrat.')) {
    return problem(403, `store operation '${parsed.data.operation}' is reserved for the platform`, PLATFORM_STORE_CODE.reservedOperation);
  }
  let outcome: StoreCallOutcome;
  const trace = traceContextOf(request);
  try {
    outcome = await env.STORE_CALLS.invoke(
      {
        vertical: policy.slug,
        tenantId: policy.tenant,
        scopeId: policy.scope,
        stores: policy.stores ?? null,
        signIn: policy.signIn ?? null,
        // B5: the deployment the router dispatched, which it asks whether the call's proof is live.
        deploymentRef: policy.deploymentRef ?? null,
      },
      parsed.data,
      ...(trace.traceparent ? [trace] : []),
    );
  } catch {
    // Not logged: a failure inside the router can carry a store's text in its message.
    return problem(503, 'the router could not be reached');
  }
  if (!outcome.ok) {
    // Only a platform code is passed on as one: anything else reads as a store's answer.
    return problem(outcome.status, outcome.message, outcome.code && isPlatformStoreCode(outcome.code) ? outcome.code : undefined);
  }
  // The router already answers a store's reserved code as a bad envelope; this holds it here
  // too, so a store's answer never reads as the platform's whichever deploy comes first.
  if ('error' in outcome.body && isPlatformStoreCode(outcome.body.error.code)) {
    return new Response(JSON.stringify({ error: { code: PLATFORM_STORE_CODE.badEnvelope, status: 502 } }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }
  // The store's envelope as the router cut it, its own refusal included: its code reaches
  // the vertical as `storeCode`, beside the platform code its status maps to.
  return new Response(JSON.stringify(outcome.body), {
    status: outcome.status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Who a call through the egress gate is from (D-91, broker RFC §8.1): the gate binding's props, which
 * only an upload sets (contracts' `egressGateBindingProps`). No tenant and no scope: the tenant a
 * call through the gate names is a claim (`EGRESS_CLAIMED_TENANT_HEADER`), which the gate keeps for
 * its own rate limit and log line and removes before the call reaches here.
 */
export interface GatedCaller {
  app: string;
  version: string;
  /** The version's declared outbound hosts; `null` for a version pushed before it declared any. */
  hosts: string[] | null;
  /**
   * The upload's mark that this release's script isolate runs platform code alone (broker RFC §6.4),
   * so the caller a platform exit writes on a call ({@link GATED_CALLER_HEADER}) is the platform's and
   * not app code's: the release's main module is the platform's prebuilt host, by the digest
   * {@link hostDigest} names (control-plane-api's `platformHostDecision`). Only `true` in the props, with
   * a digest beside it, counts; and the fence trusts it only while its own table trusts that digest.
   */
  isolated: boolean;
  /** The sha256 of the host build the upload ran the release on, when the upload marked it `isolated`. */
  hostDigest: string | null;
}

function gatedCallerOf(props: unknown): GatedCaller | null {
  if (typeof props !== 'object' || props === null) return null;
  const { app, version, hosts, isolated, hostDigest } = props as Record<string, unknown>;
  if (typeof app !== 'string' || app === '' || typeof version !== 'string' || version === '') return null;
  const digest = typeof hostDigest === 'string' ? hostDigest : null;
  const mark = isolated === true && digest !== null;
  const marked = { isolated: mark, hostDigest: mark ? digest : null };
  if (hosts === null) return { app, version, hosts: null, ...marked };
  if (!Array.isArray(hosts) || !hosts.every((h) => typeof h === 'string')) return null;
  return { app, version, hosts: hosts as string[], ...marked };
}

/** The directory's answer about a gated caller: its scope's standing and kind, and the tenant's own policy for the app. */
export interface GatedConfirmation {
  state: string;
  primary: boolean;
  /** `null` for none. Absent or anything but a policy: not known, and nothing is sent (`gatedPolicy`). */
  egressPolicy?: unknown;
}

/**
 * The tenant's own egress policy (D-91's answer 4) for the calls the gate judges: the tenant the platform's
 * exit named, for the gate's props, and the `tenantPolicy` port over the directory's one answer. `confirmed`
 * is that same answer, handed to the fence so a call asks the directory once, not twice.
 */
export interface GatedPolicy {
  tenant: string;
  tenantPolicy(): Promise<EgressTenantPolicy | null>;
  confirmed(): Promise<GatedConfirmation>;
}

/**
 * The port for one call, or null where the gate has none to pass: exactly the calls `fenceGatedCall` refuses
 * whatever a tenant wrote (the switch off, no trusted host build, no platform-written caller, a version that
 * declared no hosts). On every other call the directory is asked, at most once and only when the gate asks.
 *
 * The answer is not kept between calls: the fence asks for the scope's standing on every call anyway, so
 * the policy costs nothing beside it, and a change holds from the next call.
 *
 * Fails closed: a directory that cannot be asked throws, as does an answer with no policy in it (a router
 * from before the field) or one the directory could not read. A scope the directory does not confirm has
 * no policy to judge by; the fence refuses it on the same answer, in its own words and on its own meter.
 */
export function gatedPolicy(request: Request, props: unknown, env: Env, trust?: GatedTrust): GatedPolicy | null {
  const caller = gatedCallerOf(props);
  if (caller === null || !caller.isolated || caller.hosts === null || env[GATED_FENCE_VAR] !== 'on') return null;
  if (gateHostState(caller.hostDigest, trust?.builds) !== 'trusted') return null;
  const identity = gatedIdentityOf(request.headers.get(GATED_CALLER_HEADER));
  if (identity === null) return null;
  let asked: Promise<GatedConfirmation> | undefined;
  const confirmed = () => (asked ??= confirmGatedCaller(identity, caller.app, env));
  return {
    tenant: identity.tenant,
    confirmed,
    tenantPolicy: async () => {
      const answer = await confirmed();
      if (answer?.state !== 'ok') return null;
      const policy = answer.egressPolicy;
      if (policy === null) return null;
      if (typeof policy !== 'object') throw new Error("the tenant's policy for this app is not known");
      return policy as EgressTenantPolicy;
    },
  };
}

/** Ask the directory whose scope a gated call names (the router's `PeerCalls.gatedCaller`). Throws when it cannot be asked. */
async function confirmGatedCaller(identity: { tenant: string; scope: string }, app: string, env: Env): Promise<GatedConfirmation> {
  if (typeof env.PEER_CALLS?.gatedCaller !== 'function') throw new Error('no directory read on this binding');
  return env.PEER_CALLS.gatedCaller({ tenantId: identity.tenant, scopeId: identity.scope, app });
}

/** What the fence trusts a host build by: the deployment's own table, unless a test hands it another. */
export interface GatedTrust {
  builds?: readonly PlatformHostBuild[];
}


const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/**
 * A gated call's platform-written caller, `{"tenant","scope"}` and nothing else, or null when it is missing
 * or malformed in any part. Which scope only: whether it is the install is the directory's to say.
 */
function gatedIdentityOf(raw: string | null): { tenant: string; scope: string } | null {
  if (raw === null || raw.length > 512) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { tenant, scope, ...rest } = parsed as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (typeof tenant !== 'string' || !NAME.test(tenant) || typeof scope !== 'string' || !NAME.test(scope)) return null;
  return { tenant, scope };
}

/**
 * The fence's end of a call the egress gate admitted (D-91, broker RFC §8.1: gate, then fence). The
 * gate is an entrypoint of this worker (`EgressGate`, `egress-gate-entry.ts`), so an admitted call is
 * handed here in process and never leaves the platform between the two.
 *
 * **Every call through the gate is refused here, and nothing is sent.** A dispatch names its tenant
 * and scope, and whether the scope is the install (`primary`), because the router set them. A call
 * through the gate names only the app, the version and its hosts, set at upload. The script serves
 * every tenant of the app, and a fork of a scope can be served by the same script as the install. So
 * the fence cannot tell an install's call from a copy's, and a copy causes no outbound effect, reads
 * included (#2005, the egress row of `docs/architecture/preview-and-snapshots.md`). Unless the release
 * runs on the platform's host (below, broker RFC §6.4), this path answers every call as a copy's:
 *
 * - a credential reference, whatever `CREDENTIAL_INJECTION` says, as `credential`: injecting one needs
 *   a tenant and a scope the platform set, and the gate's tenant is a claim;
 * - anything else as `inert`, metered against the app and no tenant.
 *
 * What the deployed gate gives today is its judgement (the deny list and the declared hosts) and its
 * log line; a call it admits still ends here.
 *
 * **The one way past it** (`trustedGatedCall`), behind `GATED_FENCE=on`: a release whose upload marked
 * it as running the platform's prebuilt host (`isolated`, with the host's digest). The mark sits in the
 * binding's props until the next upload, so the host build's state is read HERE, at every call, from
 * this deployment's own table (contracts' `PLATFORM_HOST_BUILDS`), never from the upload:
 *
 * - `trusted`: the call goes on to the trusted path;
 * - `revoked`: refused (`refused`), whatever else it carries: a build withdrawn for a hole stops the
 *   releases already uploaded on it at their next call, before the next upload takes the mark off;
 * - `unknown` (a build this deployment has no row for): no mark, and the call is answered as above.
 */
export async function fenceGatedCall(request: Request, props: unknown, env: Env, ctx?: ExecutionContext, trust?: GatedTrust, confirmed?: GatedPolicy['confirmed']): Promise<Response> {
  const hostname = new URL(request.url).hostname;
  const caller = gatedCallerOf(props);
  // The caller header never leaves the platform, whichever path the call takes.
  const named = request.headers.get(GATED_CALLER_HEADER);
  if (named !== null) (request = new Request(request)).headers.delete(GATED_CALLER_HEADER);
  if (caller !== null && caller.isolated && env[GATED_FENCE_VAR] === 'on') {
    const state = gateHostState(caller.hostDigest, trust?.builds);
    if (state === 'revoked' || state === 'too-old') {
      const gated: Env = { ...env, OUTBOUND_POLICY: { slug: caller.app, tenant: '', hosts: caller.hosts, primary: false } };
      return outboundRefused(
        gated,
        'refused',
        hostname,
        caller.app,
        `${hostRefusal(state)} (D-91)`,
      );
    }
    if (state === 'trusted') return trustedGatedCall(request, caller, gatedIdentityOf(named), env, ctx, confirmed);
  }
  if (caller === null) {
    console.warn(JSON.stringify({ event: 'egress.refused', verdict: 'refused', host: hostname, vertical: null, tenant: null, gate: true }));
    return problemResponse(
      byCode('forbidden', 'the egress gate handed on a call without a caller an upload named, so nothing is sent (D-91)'),
      { [EGRESS_HEADER]: 'refused' },
      { error: 'outbound refused', host: hostname, vertical: null },
    );
  }
  const gated: Env = { ...env, OUTBOUND_POLICY: { slug: caller.app, tenant: '', hosts: caller.hosts, primary: false } };
  if (request.headers.has(CREDENTIAL_REF_HEADER)) {
    return credentialRefused(
      gated,
      hostname,
      byCode('forbidden', 'a call through the egress gate names no tenant the platform set, so no credential is injected into it; a connector call is the way a credential reaches a request (D-91)'),
    );
  }
  return outboundRefused(
    gated,
    'inert',
    hostname,
    caller.app,
    'a call through the egress gate cannot yet show whether it comes from the install or from a preview or fork, and those cause no outbound effects, so nothing is sent (D-91, #2005)',
  );
}

/**
 * The trusted half of the gate path (D-91, broker RFC §8.1): a call through the gate from a release
 * whose upload marked its script isolate as running platform code alone, on a host build this fence
 * trusts, with the fence's switch on. Then the caller a platform exit wrote is the platform's, but only
 * as to WHICH scope: the directory says whether that scope is the tenant's and the app's, whether it is
 * active and whether it is the install (the router's `PeerCalls.gatedCaller`), and the call is judged
 * as a dispatch for that confirmed caller is: the declared hosts, #2005 for a copy, and credential
 * injection for that caller alone. Narrower than a dispatch on purpose:
 *
 * - a caller missing or malformed in any part is refused (`refused`), never read as the install;
 * - a scope the directory does not confirm (another tenant's, another app's, none, or not active), or a
 *   directory that cannot be asked, is refused (`refused`);
 * - a version that declared no hosts is refused, where a dispatch would only meter it;
 * - the platform, the relay and the internal lines (peer, store, MCP, public read) are refused: a
 *   call through the gate goes to a third party or nowhere;
 * - nothing else of a dispatch's policy is carried (no peer calls, stores, public read, connection or
 *   candidate), so those doors refuse as they do for a policy without them.
 */
async function trustedGatedCall(
  request: Request,
  caller: GatedCaller,
  identity: { tenant: string; scope: string } | null,
  env: Env,
  ctx?: ExecutionContext,
  /** The directory's answer the gate already asked for (`gatedPolicy`); absent, asked here. */
  ask: () => Promise<GatedConfirmation> = () => confirmGatedCaller(identity!, caller.app, env),
): Promise<Response> {
  const hostname = new URL(request.url).hostname;
  const refuse = (detail: string): Response => {
    const gated: Env = { ...env, OUTBOUND_POLICY: { slug: caller.app, tenant: identity?.tenant ?? '', hosts: caller.hosts, primary: false } };
    return outboundRefused(gated, 'refused', hostname, caller.app, `${detail} (D-91)`);
  };
  if (identity === null) return refuse('a call through the egress gate names no caller a platform exit wrote, so nothing is sent');
  if (caller.hosts === null) return refuse('a call through the egress gate is sent only for a version that declares its outbound hosts');
  if (
    isPeerCallHost(hostname) ||
    isMcpLineHost(hostname) ||
    isStoreCallHost(hostname) ||
    isConnectorPlatformHost(hostname) ||
    isPublicReadLineHost(hostname) ||
    isPlatformHost(hostname, baseDomains(env)) ||
    hostname.toLowerCase() === relayHost(env)
  ) {
    return refuse('a call through the egress gate goes to a third-party host, never to the platform');
  }
  // The scope's standing and kind are the directory's, never the call's.
  let confirmed: GatedConfirmation;
  try {
    confirmed = await ask();
  } catch {
    return refuse('the directory could not be asked whose scope named this call through the egress gate, so nothing is sent');
  }
  if (confirmed?.state !== 'ok' || typeof confirmed.primary !== 'boolean') {
    return refuse('the scope this call through the egress gate names is not an active scope of this app in that tenant, so nothing is sent');
  }
  const policy: OutboundPolicy = {
    slug: caller.app,
    tenant: identity.tenant,
    scope: identity.scope,
    hosts: caller.hosts,
    primary: confirmed.primary,
  };
  return fence.fetch(request, { ...env, OUTBOUND_POLICY: policy }, ctx);
}

const fence = {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    // What the platform's host says to this worker alone (D-91); `gateConnectorCall` has read it.
    if (request.headers.has(EGRESS_MUST_GATE_HEADER)) (request = new Request(request)).headers.delete(EGRESS_MUST_GATE_HEADER);
    const hostname = new URL(request.url).hostname;
    // #3476: `null` unless injection is switched on AND the request names a credential, so with the
    // switch off nothing below reads the header and every path is the one it always was.
    const reference = injectionReference(request, env);
    if (
      reference !== null &&
      (isPeerCallHost(hostname) ||
        isMcpLineHost(hostname) ||
        isStoreCallHost(hostname) ||
        isConnectorPlatformHost(hostname) ||
        isPublicReadLineHost(hostname) ||
        isPlatformHost(hostname, baseDomains(env)) ||
        hostname.toLowerCase() === relayHost(env))
    ) {
      return credentialRefused(
        env,
        hostname,
        byCode('forbidden', 'a credential is injected only into a call to a third-party host the version declares, never into a call to the platform (#3476)'),
      );
    }
    // #1706: a PEER call, checked before everything else. It is neither platform egress nor a
    // third-party destination, and its address (`peer.substrat.internal`) is in no DNS zone —
    // so a call made where this worker cannot see it (from inside a Durable Object, which
    // outbound workers do not intercept) fails to resolve instead of leaving the isolate.
    if (isPeerCallHost(hostname)) {
      meter(env, hostname, 'peer');
      return peerCall(request, hostname, env);
    }
    // #3360: the internal MCP line, beside the peer call and for the same reason: an address in no
    // DNS zone, so a call egress cannot see fails rather than leaving.
    if (isMcpLineHost(hostname)) {
      meter(env, hostname, 'mcp-line');
      return mcpLine(request, hostname, env);
    }
    if (isStoreCallHost(hostname)) {
      meter(env, hostname, 'store');
      return storeCall(request, env);
    }
    // connector-scripts.md §5.2: a connector script's line to the platform, beside the store line and for
    // the same reason.
    if (isConnectorPlatformHost(hostname)) {
      meter(env, hostname, 'connector');
      return connectorPlatformLine(request, env);
    }
    // #4880: the public-read line, beside the calls above and for the same reason.
    if (isPublicReadLineHost(hostname)) return publicReadLineCall(request, env, ctx);
    if (isPlatformHost(hostname, baseDomains(env))) {
      // #2005: a fork or a preview may write to its own addresses only — any surface of the
      // same scope. Another app on the platform is real, so it answers a copy's reads and
      // refuses its writes — the destination's own auth is not the boundary here, inertness is.
      const policy = env.OUTBOUND_POLICY;
      if (policy?.primary === false && !SAFE_METHODS.has(request.method.toUpperCase()) && !isOwnHost(hostname, policy)) {
        return outboundRefused(
          env,
          'inert',
          hostname,
          policy.slug,
          'this scope is a preview or a fork, and those cause no outbound effects: it may ' +
            'write only to its own addresses, and only read from another app on the platform (#2005).',
        );
      }
      // Same-zone: hand it to the router over the service binding so it re-enters
      // resolution+dispatch instead of dying at the edge (522). The router strips any
      // inbound `x-substrat-*` and re-asserts the destination's node itself, so the
      // caller cannot forge the tenant it lands as. Policy never applies here — the
      // router's own resolution + the destination vertical's auth are the gate.
      meter(env, hostname, 'platform');
      return passThrough((r) => env.ROUTER.fetch(r), await countedAsCaller(request, env), hostname, env);
    }
    if (hostname.toLowerCase() === relayHost(env)) {
      // The platform's own relay (#981), on a different zone from the tenant apps. The
      // vertical did not choose this address — the control plane injected it as
      // `CONTROL_PLANE_URL` — so it is not part of the outbound surface a builder
      // declares, and the policy below never gets to see it. The relay authenticates
      // its own callers; being allowed here is reachability, not authorization.
      meter(env, hostname, 'relay');
      return relay(request, hostname, env);
    }
    const policy = env.OUTBOUND_POLICY;
    if (policy?.primary === false && !isOwnHost(hostname, policy)) {
      // #2005: ahead of the declared list and the unenforced pass, because whether the scope
      // may have effects at all is a question about the scope, not about the host. Its own
      // addresses are the exception on every path — a custom domain of the scope is outside the
      // platform's base domains, and is still the scope talking to itself; it then meets the
      // same declared-surface policy below that the install's request would.
      return outboundRefused(
        env,
        'inert',
        hostname,
        policy.slug,
        'this scope is a preview or a fork, and those cause no outbound effects: a ' +
          'subrequest to a third party is refused whatever the version declares (#2005).',
      );
    }
    if (!policy || policy.hosts === null) {
      // No declared surface travelled with this dispatch: a pre-#303 version (or a
      // dispatcher that passed no policy). Unenforced by design — least privilege
      // arrives version by version, not as a fleet outage — but never invisible.
      if (reference !== null) {
        // A credential never leaves where no declared surface bounds it.
        return credentialRefused(
          env,
          hostname,
          byCode('forbidden', 'this version declares no outbound surface, so no credential is injected into its calls: declare package.json substrat.outbound and push (#3476)'),
        );
      }
      meter(env, hostname, 'unenforced');
      return passThrough((r) => fetch(r), request, hostname, env);
    }
    if (matchesOutboundHost(hostname, policy.hosts)) {
      if (reference !== null) return injectAndSend(request, hostname, reference, env);
      // The one place a vertical's subrequest actually leaves for the public internet.
      meter(env, hostname, 'allowed');
      return passThrough((r) => fetch(r), request, hostname, env);
    }
    if (policy.connectionHost !== undefined && hostname === policy.connectionHost) {
      return typedHost(request, hostname, policy, reference, env);
    }
    if (publicReadAsked(env, policy)) {
      // D-86: no credential binding names a public read, so a request asking for one is refused here
      // rather than sent bare or sent with it.
      if (reference !== null) {
        return credentialRefused(
          env,
          hostname,
          byCode('forbidden', `a credential is injected only into a call to a host the version declares, and '${hostname}' is reached only as a public read, which carries none (D-86)`),
        );
      }
      // An app enabled by name reads over https; `on` keeps the rule as it was, http included.
      return publicRead(request, policy, env.PUBLIC_READ === 'apps', env, ctx);
    }
    return outboundRefused(
      env,
      'refused',
      hostname,
      policy.slug,
      `'${hostname}' is not in this app's declared outbound surface. ` +
        `Add it to package.json substrat.outbound (e.g. ["${hostname}"]) and push a new ` +
        'version — the declaration is reviewed at the admit checkpoint ' +
        '(self-serve-deploy.md §4.2, #303).',
    );
  },
};

export default fence;
