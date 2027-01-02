/**
 * The environment-wide router (K-26; control-plane.md §4.7).
 *
 * One kernel-owned worker in front of every vertical. It resolves
 * `hostname → (tenant, scope, vertical, surface)` from the directory and forwards
 * over a service binding, asserting the resolved node in request headers.
 *
 * **Not one router per vertical**: cert and DNS lifecycle in one place means a new
 * vertical gets custom domains for free. **Not one per jurisdiction**: Cloudflare's
 * Regional Services is configured per hostname, so residency is a column on the
 * binding, not a second deployment topology.
 *
 * This does not erode D-30. That decision rejects bundling verticals into one DO
 * class, which would force lockstep engine upgrades across verticals owned by
 * different companies. A router forwards; deployments stay separate.
 */
// The `/routing` subpath, not the package root: the root re-exports the scope-DO
// class, and the router must not carry code for opening scopes it has no binding to.
import {
  createFreshRouteResolver,
  createPeerCallResolver,
  createReadModelRouteResolver,
  createRouteResolver,
  DIRECTORY_RESOLUTION,
  RouteMemoryCache,
  type PeerCallDecision,
  type PeerReadModelOptions,
  type RouteResolution,
  createDeploymentHostReader,
  type RouteResolver,
} from '@substrat-run/adapter-cloudflare/routing';
// #3708: the one read of `request.cf`, through its own subpath, which carries nothing but contracts.
import { cloudflareRoutedGeo } from '@substrat-run/adapter-cloudflare/client-context';
import {
  answerFromPeerRecording,
  BROKER_RELAY_PATH,
  CONNECTOR_CALL_PATH,
  CONNECTOR_DESCRIBE_PATH,
  CONNECTOR_PROBE_PATH,
  isConnectionLevelConnectorRole,
  isServingHeld,
  SERVING_HELD_DETAIL,
  servingHeldRetryAfter,
  type ConnectionLevelConnectorRole,
  connectorCallRequest,
  CONNECTOR_CALL_FRAME_CONTENT_TYPE,
  connectorCallFrame,
  connectorCallTarget,
  egressPolicyAnswerOf,
  type EgressPolicyAnswer,
  connectorScriptCallBody,
  connectorScriptCallRequest,
  connectorScriptCallTarget,
  connectorScriptDescribeTarget,
  connectorScriptName,
  type ConnectorCallRequest,
  type ConnectorCallByteStream,
  type ConnectorCallTransportResult,
  decodeInvocationRecord,
  EXPORTED_EVENTS_HEADER,
  FIELD_COVERAGE_HEADER,
  FIELD_COVERAGE_ID_FIELD,
  INVOCATION_RECORD_HEADER,
  MCP_LINE_FORWARDED_HEADERS,
  MCP_LINE_RESOURCE_HEADER,
  mcpLineCaller,
  routedGeoHeaders,
  invocationLevelOf,
  NO_APPLICATION_DETAIL,
  peerCallRequest,
  PEER_CLIENT_OPERATION,
  peerCallResponse,
  peerCaller,
  previewCallerMessage,
  type PeerCaller,
  relayAnswer,
  relayEnvelope,
  relayHandoff,
  type RelayAnswer,
  type RelayHandoff,
  PLATFORM_REQUEST_HEADER,
  SCOPE_MOVED_HEADER,
  PLATFORM_SECRET_HEADER,
  PARENT_REQUEST_ID_HEADER,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_HOLD_QUERY,
  PEER_CALL_ONE_OWNER,
  PEER_CALL_PLACED_HEADER,
  PEER_CALL_PLACED_QUEUE,
  PEER_CALL_OWNER_HEADER,
  parentRequestIdOf,
  nextTraceparent,
  TRACEPARENT_HEADER,
  TRACESTATE_HEADER,
  evaluateRateLimits,
  PROBLEM_CONTENT_TYPE,
  problemCodeOf,
  RESPONSE_SIZE,
  problemForStatus,
  RATE_LIMIT_POLICY_HEADER,
  type RateLimiter,
  type RouteTarget,
  scopeId as scopeIdSchema,
  substratError,
  toProblem,
  type ConnectorLandingDoor,
} from '@substrat-run/contracts';
import { SCOPE_PROMPT_PATH } from '@substrat-run/contracts/wire-headers';
import { wireEndpoint, wireSignerOf, type WireSignResult } from '@substrat-run/contracts/wire-signing';
import { fieldCoverageSampled, fieldCoverageSampleRate, mintDispatchId } from './field-coverage-sample.js';
import { lengthOf, responseSizeOf, type ResponseSize } from './response-size.js';
import { resendableOf, SCOPE_MOVED_HOLD_MS, SCOPE_MOVED_RETRY_AFTER_S, scopeMovedHoldKey, type Resendable } from './scope-moved.js';
import { selectRateLimits, type RateLimitEnv } from './rate-limit-policy.js';
import { legacyWithheldFor, routerCall, sendRouterCall, wireCallerLinesOf, WireVersionRefused, type RouterCallIdentity } from './wire-version.js';
import { bearerTokenOf, decideMcpLine } from './mcp-line.js';
import { signLandingDoor } from './connector-landing-door.js';
import { connectorScriptWireOn, logConnectorScriptWire, signConnectorScriptCall, type ConnectorScriptSigning } from './connector-script-wire.js';

export interface Env {
  /**
   * The shared control plane's directory DO. The ONLY binding this worker has —
   * no `SCOPE` namespace, so the router cannot open a scope even by mistake. It
   * finds the door; it never opens it.
   */
  CONTROL_PLANE: DurableObjectNamespace;
  /**
   * The routing read model (#3395, K-72): the KV namespace the control plane publishes routes,
   * serving policy and peer-call answers to. Bound, routes and peer calls read memory → KV → the
   * directory, which answers every key the read model does not hold (one not published yet, a
   * residency-pinned one, a refusal) and is asked to publish it. Bound in production and in test;
   * unbound (local runs, tests) the router reads the directory alone, recorded as `off`. The modes
   * that once chose between these (`ROUTE_READ_MODEL`, its `ROUTE_READ_MODEL_DEFAULT` and
   * `PEER_READ_MODEL`) are gone: a secret still set under one of those names is not read.
   */
  ROUTES?: KVNamespace;
  /**
   * D-83 (#3530): `on` answers a named environment's peer call to an app with no environment of its
   * name from the recording a person gave that environment for the app, and refuses a call the
   * recording does not hold. Unset (the default) or anything else, such a call is refused as before.
   * Either way nothing but production calls production.
   */
  ENVIRONMENT_RECORDED_PEER_CALLS?: string;
  /**
   * D-90: `on` marks every synchronous call one app makes to another as itself, so the target's door
   * answers only an operation it declares a query (`PEER_CALL_HOLD_HEADER`). A queued call and one that
   * carries a person's token are never marked. Unset (the default) or anything else, none is. An app
   * built before the mark ignores it.
   */
  PEER_CALLS_QUERY_ONLY?: string;
  /**
   * #3360: `on` opens the internal MCP line (`handleMcpLine`): a master app's forwarded MCP call is
   * delivered to another app of its tenant. Unset (the default) or anything else, every call on the
   * line is refused before anything is read or resolved, so the fleet runs as it did before the line.
   */
  MCP_LINE?: string;
  /**
   * D-83 (#3530): `on` carries a relay between two environments' brokers: a named environment's message
   * goes to the broker of its pair (`targetEnvironment`), dispatched as no install. Unset, or anything
   * else, refuses it, as every scope that is not an install was refused before. Set in no environment.
   */
  ENVIRONMENT_BROKER_RELAY?: string;
  /**
   * #3491 (owner decision 2026-12-09): the apps whose supervisor relay this router admits before RFC §6.4
   * holds, as exact registry app IDs (`todo`, `acme/todo`), comma-separated. Only code the platform
   * writes belongs here (the demos, ticket0): app code shares the script's isolate with the supervisor
   * and could name another tenant's scope of the same app, which is a known limit only for code we
   * write. Unset (the default), blank, or anything that is not such a list admits no app
   * (`supervisorRelayAdmission`). There is no fleet-wide value. Set it as a secret, which a deploy keeps.
   */
  SUPERVISOR_RELAY_FIRST_PARTY_APPS?: string;
  /**
   * Shared secret presented to every vertical as `x-substrat-router`.
   *
   * The real trust boundary is that vertical workers have no public route (K-26).
   * This is the belt to that suspenders, and it earns its keep: `workers.dev` is ON
   * by default, so "the vertical is only reachable through the router" is a config
   * fact that one forgotten toggle silently reverses — and the consequence is total,
   * since a forged tenant header reads another tenant's data. A secret makes the
   * boundary hold in code even when the config slips.
   */
  ROUTER_SECRET?: string;
  /**
   * #1923: the fraction of dispatched requests the router arms the per-response field walk
   * for (`FIELD_COVERAGE_HEADER`), as a decimal in `(0, 1]` — `0.01` is one in a hundred.
   * Absent is off, and so is anything `fieldCoverageSampleRate` (`field-coverage-sample.ts`) does not read as a rate.
   * A router var, so the walk is turned on, down or off without re-pushing any vertical.
   */
  FIELD_COVERAGE_SAMPLE_RATE?: string;
  /**
   * #130: Cloudflare's native rate-limit bindings, one per bucket (`@substrat-run/contracts`
   * `rate-limit.ts` says what each counts). Either may be absent, and an absent one is not
   * counted — tests and local dev bind neither, and nothing is limited.
   */
  RATE_LIMIT_CREDENTIAL?: RateLimiter;
  RATE_LIMIT_IP?: RateLimiter;
  /** celld has no native counters. */
  RATE_LIMIT_DO?: RateLimitEnv['RATE_LIMIT_DO'];
  /**
   * #130: the budgets those bindings enforce, `{ credential: { limit, period }, ip: … }`, for
   * the headers. A binding's own limit cannot be read at runtime, so it is said twice in
   * `wrangler.jsonc`, and `test/rate-limit.test.ts` refuses the two copies differing.
   */
  RATE_LIMITS?: unknown;
  /**
   * #3706: the public delivery policy, opt-in per resolved surface (`rate-limit-policy.ts`):
   * `RATE_LIMIT_PUBLIC` names the surfaces and their address budget, `RATE_LIMIT_PUBLIC_IP` is
   * the bucket that counts it. Both absent ⇒ every surface keeps the default policy.
   */
  RATE_LIMIT_PUBLIC_IP?: RateLimiter;
  RATE_LIMIT_PUBLIC?: unknown;
  /**
   * The Workers-for-Platforms dispatch namespace holding every pushed vertical
   * (orchestration.md §5.4). The router dispatches on the scope's bound version's
   * `deploymentRef`: `env.DISPATCH.get(deploymentRef)`. Absent ⇒ the router falls
   * back to the static `VERTICAL_<SLUG>` service bindings below.
   */
  DISPATCH?: DispatchNamespace;
  /** Only the celld entry supplies this in-process handoff. */
  regionResolve?: RouteResolver;
  regionDispatch?: (target: RouteTarget, request: Request) => Promise<Response>;
  /**
   * PKCS8 Ed25519 private key, base64url, for audience `caller` (#2287). The store
   * script holds only the public key. A vertical does not hold this one. Absent ⇒
   * every store call is refused.
   */
  STORE_CALLER_KEY?: string;
  /** K-67: the actor key a person's store actor is keyed with (secret). Unset ⇒ no store call names a person. */
  STORE_ACTOR_KEY?: string;
  /**
   * K-64 (#4187): the apps whose store calls only platform code may confirm (`off`, `canary:<app>` or
   * `fleet`, read as K-58's rollouts are). Unset in every environment, which is B5's ask unchanged.
   */
  STORE_PROOF_ATTESTED?: string;
  /**
   * The router's `sign` flag (RFC wire-signing §5, step 2): `on` puts a signed envelope beside the
   * legacy headers on every request dispatched to a deployment and on every peer invocation.
   * Anything else is off, and the router sends exactly what it sent before signing existed.
   */
  WIRE_SIGN?: string;
  /**
   * K-58 step 7, the RFC's `legacy` flag per app: `off` (unset), `canary:<app>` or `fleet`, read by
   * contracts' `wireLegacyWithheldFor`. To an app it names, every route into the namespace and every
   * call the router makes goes on the envelope alone, with neither shared credential beside it; one that
   * cannot be signed is refused and nothing is sent. A refused value withholds nothing. Name an app only
   * once the wire readiness report shows every script of it verifying with values of its own.
   */
  WIRE_LEGACY_WITHHOLD?: string;
  /**
   * PKCS8 Ed25519 private key, base64url, for issuer `router` (RFC wire-signing §6). Its own pair,
   * not the store key. A deployment holds only the public half. Read only while `WIRE_SIGN` is on;
   * unset or unusable then, nothing is signed and an alarm line is written per request.
   */
  WIRE_ROUTER_KEY?: string;
  /**
   * A connector script's signed door (docs/rfc/connector-scripts.md §3.5, `connector-script-wire.ts`):
   * `on` signs a call to a `substrat-connector-*` script with this router's K-58 key, for the roles the
   * door covers (contracts' `CONNECTOR_SCRIPT_SIGNED_ROLES`), and writes one `connector-script-wire` line
   * per script call. Effective only beside `WIRE_SIGN` and a usable `WIRE_ROUTER_KEY`. A call the router does
   * not sign goes as it does today. Anything else is off.
   */
  CONNECTOR_SCRIPT_WIRE?: string;
  /**
   * §5.1 (docs/rfc/connector-scripts.md, owner decision 2026-12-08): the control plane's
   * `ConnectorLandingCalls` entrypoint, which lands what a connector script's reconcile lands through the
   * door this router signed and verified (`connector-landing-door.ts`). Unbound, every landing is
   * `unavailable`; and a reconcile reaches a script only once the control plane places one there.
   */
  CONNECTOR_LANDINGS?: { land(verified: unknown, landing: unknown, bytes?: Uint8Array): Promise<unknown> };
  /**
   * Tenant-keyed request metering (design/observability.md §4.2). The router is the
   * one place that knows which TENANT a request belonged to — Cloudflare's own
   * analytics only see scripts — so it stamps that dimension here, one datapoint
   * per resolved request. Optional: absent (tests, local dev) ⇒ no metering.
   */
  ANALYTICS?: AnalyticsEngineDataset;
  /**
   * The control plane's `RouterKicks` entrypoint — the ONE upward call the router makes
   * (platform-intents.md §"router kick"). When a vertical's response is flagged
   * `x-substrat-platform-request`, the router asks it to drain the resolved scope so the
   * scope's just-enqueued platform intent runs in seconds, not at the next sweep. The binding
   * names the caller, so the kick carries no credential. Absent (dev, self-host, a regional
   * router) ⇒ no kick, and the periodic sweep is the backstop.
   */
  ROUTER_KICKS?: Fetcher;
  /**
   * The global platform secret, presented as `x-substrat-platform` on the router's calls into a
   * vertical's `/internal` gate: a peer call, a broker relay, a connector call and a store call.
   * The same value every vertical + the control plane hold. Never identifies the caller.
   */
  PLATFORM_SECRET?: string;
  /**
   * Legacy static service bindings, keyed `VERTICAL_<SLUG>` (slug upper-cased, dashes
   * as underscores). The milestone-one shape, kept as a fallback while the dispatch
   * namespace takes over — used only when a route has no `deploymentRef`.
   */
  [binding: string]: unknown;
}

/** Minimal shape of a WfP dispatch namespace binding. */
interface DispatchNamespace {
  get(
    name: string,
    args?: Record<string, unknown>,
    options?: { outbound?: Record<string, unknown> },
  ): Fetcher;
}

/**
 * What the egress worker receives beside every subrequest the dispatched script makes
 * (#303, D-46) — via the dispatch binding's outbound `parameters`, landing there as
 * `env.OUTBOUND_POLICY`. The router only ferries it: `hosts` comes straight from the
 * resolve (the dispatched version's declared outbound surface), and the identity fields
 * are for the egress meter, not for enforcement. `hosts: null` = a pre-#303 manifest,
 * which the egress worker passes through unenforced (but still metered).
 */
interface OutboundPolicy {
  slug: string | null;
  tenant: string;
  hosts: string[] | null;
  /**
   * D-86: the public read the dispatched version declares, from the same resolve as `hosts` — the
   * most bytes one read may carry. The egress worker admits a request to a host `hosts` does not
   * name as a public read only with it. Set on a dispatch resolved from a hostname; left out of a
   * peer, connector or relay dispatch, whose undeclared hosts stay refused.
   */
  publicRead?: { maxBytes: number } | null;
  /**
   * #1706: the SCOPE this dispatch serves, the declared outgoing peer calls of the code it
   * runs, and how deep a chain of peer calls this dispatch already sits in. Together with
   * `slug` and `tenant` they are the caller's whole identity on a peer call — set here, by
   * the dispatcher, from what the directory resolved. Nothing a dispatched script does can
   * change them, which is the entire reason a peer needs no credential of its own.
   */
  scope: string;
  /**
   * #3476: the one connection a connection-level connector call (`probe`, `sweep-connection`) is made
   * for, set beside an empty `scope`. The egress worker injects that connection's credential for the
   * call and no other's. Absent on every other dispatch.
   */
  connection?: string;
  /**
   * #3476: the typed credential a `probe-candidate` tries, sealed by the control plane, when its
   * connector's code is not handed it. Here and never in the request: an outbound worker's parameters
   * are out of the dispatched script's reach. Absent on every other dispatch.
   */
  candidate?: string;
  /**
   * #4846: the host of the address the customer of the one connection this call is made for typed in.
   * The egress worker admits it beside `hosts`, by a rule of its own. It is on this dispatch alone, so
   * no other connection's call and no request the app serves gets it. Absent on every other dispatch.
   */
  connectionHost?: string;
  /**
   * D-91: set on a connector's call into a release on the platform's host (`connectorHostRelease`): the host
   * build the directory records for the script, and the team's own egress policy for the app. The egress
   * worker then runs the call through its gate. `'unknown'` when the directory could not be read, which it
   * refuses. Absent on every other dispatch.
   */
  hostRelease?: { digest: string; egressPolicy: EgressPolicyAnswer } | 'unknown';
  calls: string[] | null;
  /**
   * Scope stores the dispatched version declares (#2207). The egress worker
   * judges a store call against this list. `null` is a version that predates it.
   */
  stores: { binding: string; driver: string }[] | null;
  depth: number;
  /**
   * D-96 (#3436): the install whose call this dispatch serves, set only on a peer call made for a
   * person (`onBehalf`). The egress worker hands it on as the caller's `serving`, so the one install the
   * dispatched code may then ask who that person is comes from this router, never from the code.
   */
  serving?: { vertical: string; scopeId: string };
  /**
   * #2005: whether that scope is the real install. False for a fork, a snapshot or a
   * preview, whose third-party subrequests the egress worker refuses — those scopes cause
   * no outbound effects. From the resolve, like every field here.
   */
  primary: boolean;
  /**
   * #2005: the hostname this dispatch serves — the scope's own address, which is the one
   * platform host a non-primary scope may still write to. Absent on a peer dispatch, whose
   * target is always primary.
   */
  hostname?: string;
  /** #2005: every active hostname of that scope, from the resolve — its sibling surfaces. */
  hostnames?: string[];
  /**
   * K-67: the sign-in the directory records for that scope, from the resolve. A store call carrying
   * a person's token is verified against it; absent or null, such a call is refused. Set only on a
   * dispatch from the outside world, whose scope is the one the route resolved.
   */
  signIn?: { issuer: string; clientId: string } | null;
  /**
   * B5: the deployment this dispatch runs, so a store call it makes can be confirmed with its scope
   * through that same deployment. Set only where `stores` is, on a dispatch from the outside world.
   */
  deploymentRef?: string;
}

/** Headers the router asserts. Any inbound copy is stripped before these are set. */
const ASSERTED_PREFIX = 'x-substrat-';

const bindingNameFor = (slug: string): string =>
  `VERTICAL_${slug.toUpperCase().replace(/-/g, '_')}`;

/**
 * Who answers a resolved request, and as what: `aud` is the name a deployment in the namespace is
 * dispatched as, and `null` for a static binding. `envelopeFor` is the audience a route envelope names
 * (RFC wire-signing), and `null` where nothing is signed: a static binding, which no platform entry
 * wraps, and a region node, which hands the request to its app inside the node (`region.ts`).
 */
function verticalFor(
  env: Env,
  target: RouteTarget,
  hostname: string,
  /** The chain position this dispatch runs at: 0 off the internet, deeper for an MCP line delivery (#3360). */
  depth = 0,
): { fetcher: { fetch(request: Request): Promise<Response> }; aud: string | null; envelopeFor: string | null } | undefined {
  const region = env.regionDispatch;
  if (typeof region === 'function') {
    return { fetcher: { fetch: (request) => region(target, request) }, aud: target.deploymentRef, envelopeFor: null };
  }
  // Dispatch on the scope's bound version, if the namespace is bound and the scope
  // has one (orchestration.md §5.4). `get` returns a stub unconditionally; a script
  // that is not there (or not yet propagated, K-29) surfaces as `Worker not found.`
  // at fetch time, which the bounded retry below handles.
  if (target.deploymentRef && env.DISPATCH) {
    // Every dispatch carries the outbound policy for the egress worker (#303, D-46):
    // the dispatched version's declared outbound surface plus who is fetching, so a
    // refusal names the vertical and the meter attributes the subrequest. The router
    // never inspects the list — resolve produced it, the egress worker enforces it.
    const policy: OutboundPolicy = {
      slug: target.verticalSlug,
      tenant: target.tenantId,
      hosts: target.outboundHosts,
      publicRead: target.publicRead,
      scope: target.scopeId,
      calls: target.calls,
      stores: target.scopeStores,
      // A request from the outside world starts a chain: depth 0. A peer call sets its own
      // (see `PeerCalls` below), which is what bounds A→B→A, and so does a delivery on the
      // MCP line (#3360), which is otherwise this very path.
      depth,
      primary: target.primary,
      hostname,
      hostnames: target.hostnames,
      signIn: target.signIn,
      deploymentRef: target.deploymentRef,
    };
    const fetcher = env.DISPATCH.get(target.deploymentRef, {}, { outbound: { OUTBOUND_POLICY: policy } });
    return { fetcher, aud: target.deploymentRef, envelopeFor: target.deploymentRef };
  }
  // Fallback: the milestone-one static service binding, for a route with no version.
  if (!target.verticalSlug) return undefined;
  const binding = env[bindingNameFor(target.verticalSlug)];
  // A Fetcher is an object with .fetch; anything else in this slot is misconfiguration.
  return binding && typeof (binding as Fetcher).fetch === 'function'
    ? { fetcher: binding as Fetcher, aud: null, envelopeFor: null }
    : undefined;
}

/**
 * Build the forwarded request.
 *
 * Every `x-substrat-*` header from the client is DROPPED before ours are set. The
 * vertical trusts these headers absolutely — they are the tenant it serves — so the
 * router must be the only thing that can write them. Stripping by prefix rather than
 * by name means a header added later is covered by default instead of by remembering.
 */
function assertNode(
  request: Request,
  target: RouteTarget,
  {
    secret,
    fieldCoverageId,
    trace,
    legacy = true,
  }: {
    secret?: string;
    fieldCoverageId?: string | null;
    trace?: RequestTrace;
    /**
     * #3360: whether the legacy node goes at all. `false` for a request that goes on the envelope
     * alone: its node is the envelope's to say, and a node without the credential would read to the
     * entry as a legacy credential presented and wrong.
     */
    legacy?: boolean;
  },
): Request {
  const headers = new Headers();
  for (const [k, v] of request.headers) {
    if (!k.toLowerCase().startsWith(ASSERTED_PREFIX)) headers.set(k, v);
  }
  if (legacy) {
    headers.set('x-substrat-tenant', target.tenantId);
    headers.set('x-substrat-scope', target.scopeId);
    headers.set('x-substrat-surface', target.surface);
    if (target.verticalSlug) headers.set('x-substrat-vertical', target.verticalSlug);
    if (secret) headers.set('x-substrat-router', secret);
  }
  // #1923: this request is in the field-coverage sample, and the value is its dispatch id. Under
  // the stripped prefix like the rest, so the only copy a vertical ever sees is this one.
  if (fieldCoverageId) headers.set(FIELD_COVERAGE_HEADER, fieldCoverageId);
  // #3708: where the client is, coarse (country, ISO 3166-2 region, continent), from the edge's own
  // `request.cf`, which a dispatched worker cannot read. Under the stripped prefix like the rest, so
  // a request with no `cf` (or one the edge could not place) reaches the vertical with no geo at all,
  // never with the caller's.
  for (const [name, value] of Object.entries(routedGeoHeaders(cloudflareRoutedGeo((request as { cf?: unknown }).cf)))) {
    headers.set(name, value);
  }
  // #3368: the trace this router continued or started, under its own span. A caller's
  // `tracestate` goes along only beside the trace it belongs to: a new trace drops it.
  if (trace) {
    headers.set(TRACEPARENT_HEADER, trace.traceparent);
    if (!trace.continued) headers.delete(TRACESTATE_HEADER);
  }
  return new Request(request, { headers });
}

/** #3368: the trace one routed request is dispatched under — {@link nextTraceparent}'s answer. */
type RequestTrace = ReturnType<typeof nextTraceparent>;

/**
 * #3368: the `traceparent` a platform call goes out with — the trace the caller handed over in
 * `context` continued under this router's span, or a new one when it handed none that parses.
 * A correlation id only: nothing here decides anything by it.
 */
export function traceparentFor(context: unknown): string {
  const incoming = context !== null && typeof context === 'object' ? (context as { traceparent?: unknown }).traceparent : undefined;
  return nextTraceparent(incoming).traceparent;
}

/** What the router's signer did for one request (RFC wire-signing §8). Absent when it did not try. */
type WireSignOutcome = WireSignResult['outcome'];

/**
 * The router's wire signer (RFC wire-signing §5, step 2): `null` while `WIRE_SIGN` is off, which is
 * the default, so every request goes out as it did before signing existed.
 */
const routerSignerOf = (env: Env) => wireSignerOf({ sign: env.WIRE_SIGN, key: env.WIRE_ROUTER_KEY });

/**
 * The request the signer handed back, writing the alarm for one it could not sign (RFC §8): why,
 * never a key. It goes either way, with its legacy headers and its whole body.
 */
function sent(result: WireSignResult, kind: 'route' | 'call', aud: string): Request {
  if (result.outcome === 'failed') console.error(JSON.stringify({ router: 'wire-sign-failed', kind, aud, reason: result.reason }));
  return result.request;
}

/**
 * A dispatch failure that a retry might fix.
 *
 * Observed while verifying K-28: a freshly-deployed user worker is not instantly
 * reachable everywhere. One scope got `Worker not found.` for ~15s while sibling
 * scopes on the SAME script succeeded — its Durable Object had placed in a colo the
 * script had not propagated to. It healed on its own.
 *
 * Cloudflare's own guidance for this error is to return 404, which is right when the
 * script genuinely is not there and wrong during that window: it turns a transient
 * gap into a hard failure for whichever tenants happen to land in a cold colo.
 *
 * There is no propagation-complete signal to wait for, so this is not a delay. It is
 * one bounded retry, which is also the mitigation that survives being wrong about the
 * cause — the colo explanation is an inference from the symptom, not something
 * Cloudflare documents, and a retry does not depend on it being right.
 */
const isTransientDispatchFailure = (e: unknown): boolean =>
  e instanceof Error && e.message.startsWith('Worker not found');

/**
 * Retry only requests with no body — deliberately.
 *
 * A retry is safe when we know the first attempt had no effect. We do not always know
 * that: if the failure came after the request reached the vertical, re-sending a POST
 * could run the same mutation twice, and a double-charged customer is a worse outcome
 * than a 502. Bodyless requests carry no mutation to duplicate, and they are the ones
 * a person actually sees fail — a page load, not a form submit.
 */
const isReplayable = (request: Request): boolean => request.body === null;

/**
 * Built per request, deliberately — nothing here is cached.
 *
 * This used to memoise the resolver in a WeakMap. That was wrong, and it failed in
 * production with "Cannot perform I/O on behalf of a different request": the resolver
 * closed over a Durable Object STUB, and a stub belongs to the request that created
 * it. The comment defending the cache reasoned about the wrong hazard entirely — it
 * worried about the map outliving its env, and missed that the stub could not outlive
 * a single request.
 *
 * Constructing a closure over a namespace binding costs nothing. Caching anything
 * derived from one costs a production outage that only appears on the SECOND request.
 */
const resolverFor = (
  env: Env,
  /** #3707: told how the route was read, for this request's line and datapoint. */
  observe: (resolution: RouteResolution) => void,
): RouteResolver => {
  if (env.regionResolve) return env.regionResolve;
  // Unbound, there is no read model to read: the directory answers, recorded as `off`, since it is.
  if (!env.ROUTES) {
    const resolve = createRouteResolver(env.CONTROL_PLANE);
    return async (hostname) => {
      const target = await resolve(hostname);
      observe(DIRECTORY_RESOLUTION);
      return target;
    };
  }
  return createReadModelRouteResolver({
    controlPlane: env.CONTROL_PLANE,
    kv: env.ROUTES,
    cache: routeMemory,
    mode: 'on',
    observe,
  });
};

/**
 * The peer resolver's read-model options (#3395 follow-up, K-72). App calls can fill missing keys
 * from the directory and share cached serving policies with routes. Person calls use published
 * entries and a separate, shorter cache. On a miss they can ask for publication in the background.
 */
const peerReadModelOf = (env: Env, ctx?: Pick<ExecutionContext, 'waitUntil'>): PeerReadModelOptions | undefined =>
  env.ROUTES ? { kv: env.ROUTES, cache: routeMemory, mode: 'on', ...(ctx ? { waitUntil: (work) => ctx.waitUntil(work) } : {}) } : undefined;

/**
 * #3395: one isolate's memory of routes, kept across requests. Unlike the memoised resolver the
 * comment above buries, it holds PLAIN DATA — parsed KV entries and directory rows — and never a
 * stub, a binding or anything a request created, so a later request may read it.
 */
const routeMemory = new RouteMemoryCache();

/**
 * A response with headers changed. A dispatched response's headers are immutable, so it is
 * rebuilt around the same body and status — once, however many headers change — except an
 * upgrade, which carries a socket a rebuilt response would drop; that one is answered as it
 * came, headers and all.
 */
function withHeaders(response: Response, change: { set?: Record<string, string>; remove?: string[] }): Response {
  if (response.status === 101 || (response as Response & { webSocket?: unknown }).webSocket) return response;
  const out = new Response(response.body, response);
  for (const name of change.remove ?? []) out.headers.delete(name);
  for (const [name, value] of Object.entries(change.set ?? {})) out.headers.set(name, value);
  return out;
}

/**
 * Record one resolved request (design/observability.md §4.2/§4.3): an Analytics
 * Engine datapoint keyed by tenant, and one structured log line carrying the same
 * fields for the telemetry query path. Blob/double order is a published shape —
 * `ROUTER_REQUEST_POINT` in contracts names each ordinal, every reader of the dataset
 * takes them from there, and this worker's test holds what is written here to it — so
 * it only ever grows, never reorders:
 * index [tenantId]; blobs [vertical, scope, surface, statusClass, rayId,
 * operation, problemCode, principalKind, level, entityTypes, route, processStates, routeMode, routeSource];
 * doubles [durationMs, status,
 * responseBytes, responseSize].
 *
 * Blobs 6–9 are #1904's, and are what the request histogram and facets read. The first three
 * are the vertical's own record, handed back on `INVOCATION_RECORD_HEADER` (empty when the
 * request reached no operation, or the vertical predates the header); the level is the
 * router's, from the status and that problem code, so a request is filed under one even when
 * the vertical said nothing. The index stays the tenant the router resolved. Blob 10 is #2762's
 * `entity` facet, blob 11 its `path` facet (the route that answered) and blob 12 its `state` facet
 * (the lifecycle moves the request made, by type and state), all from the same header.
 * Blobs 13–14 are #3707's: the mode the route was read in and what answered it (memory, KV or the
 * directory), so a datapoint shows whether the read model is serving.
 *
 * Doubles 3–4 are #3709's: the response body's size when the router knew it without reading the
 * body, and a code saying whether it did (`RESPONSE_SIZE`). A datapoint written before them reads
 * both as 0, which the code names `unrecorded`, so the history keeps meaning what it meant.
 */
function record(
  env: Env,
  target: RouteTarget,
  m: {
    hostname: string;
    rayId: string | null;
    status: number;
    threw: boolean;
    durationMs: number;
    invocation: ReturnType<typeof decodeInvocationRecord>;
    /** #1923: the request's field-coverage dispatch id, when it was in the sample. */
    fieldCoverageId: string | null;
    /** The router's own effective sampling rate for this dispatch. */
    fieldCoverageRate: number;
    /** RFC wire-signing §8: whether the dispatch went out signed, when the signer tried. */
    wire?: WireSignOutcome;
    /** #3368: the trace the request was dispatched under, shared with the vertical's line. */
    traceId?: string;
    /** #3709: the size of the response the router handed back, or that it does not know it. */
    size: ResponseSize;
    /** #3707: the mode the route was read in, and what answered it. */
    resolution?: RouteResolution;
    /**
     * K-58, #3373: the dispatch-namespace script the request was handed to, when it was. Absent for a
     * request refused before the dispatch and for a route served by a static binding.
     */
    deploymentRef?: string;
  },
): void {
  const statusClass = `${Math.floor(m.status / 100)}xx`;
  const { operation, problemCode, principalKind, entityTypes, route, processStates } = m.invocation;
  try {
    env.ANALYTICS?.writeDataPoint({
      indexes: [target.tenantId],
      blobs: [
        target.verticalSlug ?? '',
        target.scopeId,
        target.surface,
        statusClass,
        m.rayId ?? '',
        operation ?? '',
        problemCode ?? '',
        principalKind ?? '',
        invocationLevelOf(m.status, m.threw, problemCode),
        entityTypes ?? '',
        route ?? '',
        processStates ?? '',
        m.resolution?.mode ?? '',
        m.resolution?.source ?? '',
      ],
      doubles: [m.durationMs, m.status, m.size.code === RESPONSE_SIZE.known ? m.size.bytes : 0, m.size.code],
    });
  } catch {
    // Metering must never fail a request.
  }
  console.log(
    JSON.stringify({
      router: 'request',
      tenantId: target.tenantId,
      scopeId: target.scopeId,
      vertical: target.verticalSlug,
      surface: target.surface,
      hostname: m.hostname,
      rayId: m.rayId,
      status: m.status,
      durationMs: m.durationMs,
      // #3709: the same size on the line, absent when the router did not know it.
      ...(m.size.code === RESPONSE_SIZE.known ? { responseBytes: m.size.bytes } : {}),
      // #1923: the provenance a field-coverage report is joined to — only this line, written
      // by the router, says which tenant and app a dispatch id was minted for.
      ...(m.fieldCoverageId ? { [FIELD_COVERAGE_ID_FIELD]: m.fieldCoverageId } : {}),
      ...(m.fieldCoverageId ? { fieldCoverageRate: m.fieldCoverageRate } : {}),
      // The signer's count (RFC wire-signing §8), per deployment and tenant, only while it signs.
      ...(m.wire ? { wire: m.wire } : {}),
      ...(m.traceId ? { traceId: m.traceId } : {}),
      // #3707: how the route was read: `on` with what answered it, or `off` where `ROUTES` is unbound.
      ...(m.resolution ? { routeMode: m.resolution.mode, routeSource: m.resolution.source } : {}),
      // K-58, #3373: the script dispatched to, so the readiness report can compare the requests each
      // deployment was handed with the `wire` lines its entry wrote, and name one that wrote none.
      ...(m.deploymentRef ? { deploymentRef: m.deploymentRef } : {}),
    }),
  );
}

/** Whether this isolate has said its router has no kick binding: once, so a router wired without it is not noisy. */
let kickUnwiredSaid = false;

/** A thrown kick's reason, bounded: its name and the start of its message. It carries no credential, since none travels. */
const kickFailureOf = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : 'not an Error').slice(0, 200);

/**
 * The router kick (platform-intents.md §"router kick").
 *
 * A vertical enqueues a platform intent in its own scope DO and flags it on the response
 * with `x-substrat-platform-request`. The router is the one hop that already knows the
 * resolved `(tenant, scope)`, so it pings the control plane to drain that scope NOW —
 * collapsing the control plane's 15-minute cron sweep latency to seconds.
 *
 * Deliberately best-effort and out of band (`ctx.waitUntil`, after the response is
 * returned): the header is a HINT, not a dependency. The intent is already durably
 * enqueued, and the periodic sweep drains it regardless — so a failed, slow, or
 * unconfigured kick costs latency, never correctness, and never delays the response the
 * user already has. It goes over the binding that names this router (`ROUTER_KICKS`) and
 * carries no credential; with no such binding there is no kick. What drains the scope without
 * it: its pending intents, the scope's own wake (2 s after the commit, K-69); its exported
 * events' outgoing edges, the periodic sweep.
 */
async function kickDrain(
  env: Env,
  target: RouteTarget,
  /**
   * What the response flagged (#1705 PR 2): intents to drain, exported events whose producer's
   * outgoing edges should run now, or both. Carried so the control plane does only the work the
   * response asked for. A control plane that predates `exports` ignores it and drains intents.
   */
  flags: { platformRequests: boolean; exports: boolean },
  /**
   * The scope the response's intent flag names (its header value), when it names one. Passed
   * beside the routed scope, never instead of it: the control plane drains it only when it
   * shares the routed scope's tenant and vertical, so a response cannot aim the drain anywhere
   * its own deployment does not serve.
   */
  namedScopeId?: string,
): Promise<void> {
  const kicks = env.ROUTER_KICKS;
  if (!kicks) {
    // Not wired (dev / self-host / a regional router): the sweep is the backstop. Said once per
    // isolate, so a router that should have the binding is not silently up to 15 minutes slow (#966).
    if (!kickUnwiredSaid) {
      kickUnwiredSaid = true;
      console.warn(JSON.stringify({ substrat: 'router-kick-unwired', scopeId: target.scopeId }));
    }
    return;
  }
  const kick = () =>
    new Request(`https://control-plane${SCOPE_PROMPT_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: target.tenantId,
        scopeId: target.scopeId,
        ...flags,
        ...(namedScopeId && namedScopeId !== target.scopeId ? { namedScopeId } : {}),
      }),
    });
  try {
    const response = await kicks.fetch(kick());
    // The answer's body is never read: cancelled, so the connection is not held open for it.
    await response.body?.cancel().catch(() => undefined);
    // A kick the control plane answers with a refusal or an error is as lost as a thrown one, so it writes
    // the same line, with the status.
    if (!response.ok) {
      console.error(JSON.stringify({ substrat: 'router-kick-failed', scopeId: target.scopeId, status: response.status, reason: `answered ${response.status}` }));
    }
  } catch (error) {
    // A kick is pure latency optimization; the sweep still drains this scope. One line per failed kick,
    // never asked again another way.
    console.error(JSON.stringify({ substrat: 'router-kick-failed', scopeId: target.scopeId, reason: kickFailureOf(error) }));
  }
}

/**
 * Count one resolved request against its budgets (#130), before it is dispatched.
 *
 * Here, after the resolve, because the key needs the tenant and scope the directory named —
 * never one the request names — and before the dispatch, because a refused request should
 * cost the vertical nothing. Answers the 429 to send, or the `RateLimit-Policy` value to put
 * on the response the vertical gives (absent when nothing was counted).
 *
 * Fails OPEN, loudly: a counter that throws, or bindings with no readable budgets, let the
 * request through with a log line. The limiter guards capacity, not access — the vertical
 * still authenticates and authorizes every request — and a closed limiter would make its own
 * outage every tenant's.
 */
async function enforceRateLimits(
  env: Env,
  request: Request,
  target: RouteTarget,
  /**
   * The address the request is counted under in place of its client's IP. Set for an MCP line
   * delivery (#3360), which comes from no client address: without it every app's line traffic to
   * one target would share that target's single anonymous budget.
   */
  address?: string,
): Promise<{ refused: Response } | { policyHeader: string | null }> {
  const at = { tenantId: target.tenantId, scopeId: target.scopeId };
  // #3706: the policy is chosen by the surface the directory resolved, never by the request.
  const selected = selectRateLimits(env, target.surface, request.headers);
  if (!selected.count) {
    if (selected.unavailable) console.error(JSON.stringify({ router: 'rate-limit-unavailable', ...at, reason: selected.unavailable }));
    return { policyHeader: null };
  }
  if (selected.fallback) {
    console.error(JSON.stringify({ router: 'rate-limit-policy-fallback', ...at, surface: target.surface, reason: selected.fallback }));
  }
  const { refusal, policyHeader, unavailable } = await evaluateRateLimits({
    subject: { ...at, headers: request.headers, clientIp: address ?? request.headers.get('cf-connecting-ip'), method: request.method },
    policies: selected.policies,
    limiters: selected.limiters,
    instance: new URL(request.url).pathname,
  });
  if (unavailable) {
    console.error(JSON.stringify({ router: 'rate-limit-unavailable', ...at, policy: selected.policy, ...unavailable }));
  }
  if (refusal) return { refused: sizedJson(refusal.body, refusal) };
  return { policyHeader };
}

/**
 * A refusal the router answers itself, as the problem document it is (#113): the same shape and
 * media type a vertical answers, with `error` beside `detail` until that window closes. The
 * sentence is the one these routes always answered, so a caller reading the text still can.
 */
export function answerProblem(status: number, detail: string, headers?: Readonly<Record<string, string>>): Response {
  // The 404 is the taxonomy's `not_found`, as a vertical's scope gate answers it, so a request that
  // raced the directory reads the same from either side; the rest have no code and say so.
  const body = status === 404 ? toProblem(substratError('not_found', detail)) : problemForStatus(status, detail);
  return sizedJson(body, { status, headers: { ...headers, 'content-type': PROBLEM_CONTENT_TYPE } });
}

/**
 * A JSON body the router answers itself, with its `Content-Length` written out (#3709). workerd
 * does not put a length it computed on a response's headers, so without this a refusal the router
 * built byte by byte would be metered as a size it does not know.
 */
function sizedJson(body: unknown, init: { status: number; headers?: Readonly<Record<string, string>> }): Response {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  return new Response(bytes, { status: init.status, headers: { ...init.headers, 'content-length': String(bytes.byteLength) } });
}

async function dispatch(
  env: Env,
  request: Request,
  target: RouteTarget,
  hostname: string,
  /** #1923: the dispatch id of a request in the field-coverage sample; the same on a retry. */
  fieldCoverageId: string | null,
  /** What the signer did for this request, for the request line: set only when it tried. */
  signing: { outcome?: WireSignOutcome },
  /** #3368: the trace the request is dispatched under; the same on a retry. */
  trace?: RequestTrace,
  /** The chain position the target runs at (`verticalFor`). */
  depth = 0,
  /**
   * #3360: the request goes on the envelope alone — version 2, and WITHOUT the shared router
   * credential, which K-58 retires and to which the MCP line must add no caller. One that cannot be
   * signed so is never sent: no fallback to the legacy headers.
   */
  signedOnly = false,
  /**
   * #4149: the caller a line delivery's route names (K-66 amended), only on a signed-only request.
   * Absent, the route names none.
   */
  lineCaller?: RouterCallIdentity,
  /**
   * K-58, #3373: set to the namespace script once an attempt reached it, and never for a request
   * refused here first (one that cannot be signed, no binding) or one every attempt of which met
   * `Worker not found`, so the request line counts only what a deployment's entry was given to judge.
   */
  handed: { deploymentRef?: string } = {},
): Promise<Response> {
  const reached = verticalFor(env, target, hostname, depth);
  if (!reached) {
    // The map says which vertical answers and no binding provides it. That is our
    // misconfiguration, not the caller's — 502, and it is worth logging loudly.
    console.error(
      `router: no service binding ${bindingNameFor(target.verticalSlug ?? '?')} for ` +
        `hostname ${hostname} (scope ${target.scopeId})`,
    );
    return answerProblem(502, 'This application is not available.');
  }

  // `target.region` is carried but not enforced here: Regional Services pins TLS
  // termination and processing at the edge, ahead of this worker, and the DO
  // jurisdiction pins storage and execution (K-7). Both halves are configuration.
  // Re-checking it in code would be a third enforcement point that can disagree.
  const { fetcher: vertical, aud, envelopeFor } = reached;
  // K-58 step 7: to an app the router's `WIRE_LEGACY_WITHHOLD` names, a route into the namespace goes on
  // the envelope alone, as a signed-only one does: no shared router credential beside it, and one that
  // cannot be signed is refused, never sent with neither. Where nothing is signed (no `envelopeFor`) the
  // request keeps its legacy headers whatever the setting says.
  if (envelopeFor !== null && legacyWithheldFor(env.WIRE_LEGACY_WITHHOLD, target.verticalSlug)) signedOnly = true;
  // A region node's app is handed no shared router credential, whatever the router's environment holds.
  const secret = typeof env.regionDispatch === 'function' ? undefined : env.ROUTER_SECRET;
  const assertion = { secret, legacy: !signedOnly, fieldCoverageId, ...(trace ? { trace } : {}) };
  const make = () => assertNode(request, target, assertion);
  // RFC wire-signing step 2: a route envelope beside the legacy headers, for the deployment the
  // request is dispatched to (`envelopeFor`), minted again for the retry. Only a dispatch into the namespace
  // is signed, since only those deployments carry the platform's entry; and a request to a path the
  // entry reads as the internal surface is never signed, as a route or as a call.
  const signer = envelopeFor === null ? null : routerSignerOf(env);
  // A route the signer cannot sign still goes with its legacy headers (`src/wire-version.ts`); a
  // signed-only request is refused rather than sent unsigned.
  const forward = async (): Promise<Request> => {
    if (envelopeFor === null || !signer || wireEndpoint(new URL(request.url).pathname).kind !== 'route') {
      if (signedOnly) throw new WireVersionRefused(envelopeFor === null ? 'no-deployment' : !signer ? 'unsigned' : 'not-a-route');
      return make();
    }
    const result = await signer(make(), {
      iss: 'router',
      kind: 'route',
      aud: envelopeFor,
      tenantId: target.tenantId,
      scopeId: target.scopeId,
      surface: target.surface,
      vertical: target.verticalSlug,
      // Only ever beside `signedOnly`: the MCP line's delivery.
      ...(signedOnly && lineCaller ? await wireCallerLinesOf(lineCaller) : {}),
    });
    signing.outcome = result.outcome;
    if (signedOnly && result.outcome === 'failed') {
      console.error(JSON.stringify({ router: 'wire-sign-refused', kind: 'route', aud: envelopeFor, v: 2, reason: result.reason }));
      throw new WireVersionRefused(result.reason);
    }
    return sent(result, 'route', envelopeFor);
  };
  let forwarded: Request;
  try {
    forwarded = await forward();
  } catch (e) {
    if (!(e instanceof WireVersionRefused)) throw e;
    return answerProblem(503, `This router could not sign the request as version 2 (${e.reason}). Nothing was sent.`);
  }

  /**
   * One attempt at the deployment. K-58, #3373: it was handed the request, and so its entry ran,
   * unless the namespace answered `Worker not found` first (the propagation gap), so only an attempt
   * that answered or failed some other way marks it. A retry that reaches it marks it as well.
   */
  const attempt = async (req: Request): Promise<Response> => {
    try {
      const response = await vertical.fetch(req);
      if (aud !== null) handed.deploymentRef = aud;
      return response;
    } catch (e) {
      if (aud !== null && !isTransientDispatchFailure(e)) handed.deploymentRef = aud;
      throw e;
    }
  };
  try {
    return await attempt(forwarded);
  } catch (e) {
    if (!isTransientDispatchFailure(e) || !isReplayable(request)) throw e;
    try {
      return await attempt(await forward());
    } catch (retryError) {
      if (!isTransientDispatchFailure(retryError)) throw retryError;
      // Twice is enough to distinguish a propagation gap from a script that is
      // simply not there. Bounded, so a real misconfiguration fails fast instead
      // of hanging — 502, the same answer as a vertical with no binding.
      console.error(
        // outward-words-allow: a staff log line, searched by its words; a rename breaks a saved search
        `router: vertical '${target.verticalSlug}' not found on retry for ` +
          `hostname ${hostname} (scope ${target.scopeId})`,
      );
      return answerProblem(502, 'This application is not available.');
    }
  }
}

/**
 * The request as the vertical is handed it: the same request, with a body the router pumps itself.
 *
 * workerd neuters an incoming request's body once the response to it is sent. Handed on as it came,
 * the body is pumped into the dispatch by the runtime, and a vertical that answers without reading it
 * (a 404 for a path it does not serve, which is what a scanner's POST gets) leaves that pump still
 * reading after the router's response has gone. The read fails, and the failure is reported on the
 * router's own trace as an uncaught `TypeError: Can't read from request stream after response has
 * been sent.`, on a request that went fine. Piped through a stream of the router's, the same end is
 * a `pipeTo` the router holds in `waitUntil` and lets go of: once the response is sent the body can
 * no longer be read by anyone, so a body the vertical did not read has nowhere left to go. A real
 * failure while the vertical IS reading (a client gone mid-upload) still reaches it, as an error on
 * the body it reads, since `pipeTo` aborts the stream it writes.
 *
 * `FixedLengthStream` keeps a declared `Content-Length` on the dispatch, as a body passed on whole
 * kept it; a body without one goes through an `IdentityTransformStream`, unsized as it came. Both are
 * native streams, so the pump moves no byte through JavaScript.
 *
 * Only with an execution context, since one is what holds the pump: the runtime always passes one.
 */
function withRouterBody(request: Request, ctx: Pick<ExecutionContext, 'waitUntil'> | undefined): Request {
  if (!ctx || request.body === null) return request;
  const length = lengthOf(request.headers.get('content-length'));
  const { readable, writable } = length === null ? new IdentityTransformStream() : new FixedLengthStream(length);
  ctx.waitUntil(request.body.pipeTo(writable).catch(() => undefined));
  // `duplex: 'half'` is what the Fetch standard asks of a stream body; workerd's types omit it.
  return new Request(request, { body: readable, duplex: 'half' } as RequestInit);
}

/**
 * The answer to a request whose copy of the scope said it is no longer the one served (`SCOPE_MOVED_HEADER`),
 * the rules in `src/scope-moved.ts`. What this isolate kept for the hostname is dropped and the directory, never
 * KV, is asked again. Another script now serving the same scope gets the request once more, signed for it; any
 * other answer, or none, passes the refusal on with `Retry-After`, and holds the directory off for that hostname
 * a few seconds. A region's own router resolves routes its own way, so it only passes the refusal on. Each
 * outcome writes one line (`router: 'scope-moved'`).
 */
async function afterScopeMoved(
  env: Env,
  refused: Response,
  target: RouteTarget,
  hostname: string,
  sendable: Resendable,
  send: (to: RouteTarget, request: Request) => Promise<Response>,
): Promise<Response> {
  const passOn = (done: ScopeMovedDone, to: string | null = null) => {
    scopeMovedLine({ path: 'route', scopeId: target.scopeId, from: target.deploymentRef, to, done });
    return withHeaders(refused, { set: { 'retry-after': String(SCOPE_MOVED_RETRY_AFTER_S) } });
  };
  if (env.regionResolve) return passOn('region');
  const hold = scopeMovedHoldKey(`h:${hostname}`);
  if (routeMemory.get(hold, Date.now())) return passOn('held');
  // Only the same tenant and scope, served by another script: a hostname given to another scope meanwhile is
  // never handed this scope's request.
  const elsewhere = (t: RouteTarget) => t.tenantId === target.tenantId && t.scopeId === target.scopeId && t.deploymentRef !== target.deploymentRef;
  let fresh: RouteTarget | undefined;
  try {
    fresh = await createFreshRouteResolver({ controlPlane: env.CONTROL_PLANE, ...(env.ROUTES ? { cache: routeMemory } : {}) })(hostname, elsewhere);
  } catch {
    fresh = undefined;
  }
  if (!fresh || !elsewhere(fresh)) {
    routeMemory.set(hold, true, Date.now() + SCOPE_MOVED_HOLD_MS);
    return passOn(fresh ? 'not-moved' : 'unanswered');
  }
  // A body the router did not keep is never sent twice: the caller tries again, and meets the new route.
  if (sendable.again === null) return passOn('body-not-kept', fresh.deploymentRef);
  await refused.body?.cancel().catch(() => undefined);
  scopeMovedLine({ path: 'route', scopeId: target.scopeId, from: target.deploymentRef, to: fresh.deploymentRef, done: 'sent-again' });
  return send(fresh, sendable.again());
}

/** What the router did with a refusal that named the scope as moved, for its one line. */
type ScopeMovedDone = 'sent-again' | 'body-not-kept' | 'not-moved' | 'unanswered' | 'held' | 'region' | 'moved-again';

/** One line per request the router sent again, or passed on, because its copy of the scope said it moved. */
function scopeMovedLine(line: { path: 'route' | 'peer'; scopeId: string; from: string | null; to: string | null; done: ScopeMovedDone }): void {
  console.log(JSON.stringify({ router: 'scope-moved', ...line }));
}

/** Whether `response` is a copy's refusal naming `scopeId` as no longer served there: a 409 with the header. */
const isScopeMoved = (response: Response, scopeId: string): boolean =>
  response.status === 409 && response.headers.get(SCOPE_MOVED_HEADER) === scopeId;

/**
 * Serve ONE request whose hostname already resolved: rate limits, the dispatch with its asserted
 * node, the vertical's flags read and stripped, the drain kicked, the request line written. The
 * public `fetch` is resolution plus this; an MCP line delivery (#3360) is its own decision plus
 * this, so a forwarded call reaches the target exactly as a request off the internet would.
 */
async function serveRouted(
  env: Env,
  request: Request,
  target: RouteTarget,
  hostname: string,
  ctx: ExecutionContext | undefined,
  opts: {
    /** #3707: how the route was read, for the request line. */
    resolution?: RouteResolution;
    /** The chain position the target runs at; 0, a request off the internet, when absent. */
    depth?: number;
    /** The rate-limit address in place of the client's IP (`enforceRateLimits`). */
    address?: string;
    /** #3360: on the envelope alone, never the shared credential (`dispatch`). */
    signedOnly?: boolean;
    /** #4149: the caller a line delivery's route envelope names (`dispatch`). */
    lineCaller?: RouterCallIdentity;
  } = {},
): Promise<Response> {
  const startedAt = Date.now();
  // If dispatch throws (non-transient vertical error), the runtime answers 500 —
  // record it as such; the finally is what makes error paths count in the metrics.
  let status = 500;
  let threw = true;
  let invocation = decodeInvocationRecord(null);
  // #3709: measured from the response that leaves, below; a dispatch that throws has none.
  let size: ResponseSize = responseSizeOf(request, null);
  // #1923: whether this request is in the field-coverage sample, drawn once, so a retry is
  // the same request in or out of it. Its id rides the assertion and this router's line.
  const fieldCoverageRate = fieldCoverageSampleRate(env.FIELD_COVERAGE_SAMPLE_RATE);
  const fieldCoverageId = fieldCoverageSampled(fieldCoverageRate)
    ? mintDispatchId()
    : null;
  const signing: { outcome?: WireSignOutcome } = {};
  // #3368: honour the caller's trace if it is one, or start one here. Its id is a correlation
  // id on this router's line and the vertical's, never anything a decision reads.
  const trace = nextTraceparent(request.headers.get(TRACEPARENT_HEADER));
  /** K-58, #3373: what `dispatch` handed the request to, for the request line; set only once it was. */
  const handed: { deploymentRef?: string } = {};
  try {
    // D-88's serving ceiling: a held tenant's apps serve nothing until the hold lapses, judged on this
    // router's clock, so the month turning ends it with no write. Answered before the rate limits and
    // the dispatch, so nothing of the app runs. The visitor reads only that the app is temporarily
    // unavailable and when to retry; the request is recorded under the tenant as `serving_held`, so
    // the team's own views say why.
    const at = Date.now();
    if (target.servingHeldUntil !== null && isServingHeld(target.servingHeldUntil, at)) {
      const held = answerProblem(503, SERVING_HELD_DETAIL, { 'retry-after': String(servingHeldRetryAfter(target.servingHeldUntil, at)) });
      status = 503;
      threw = false;
      invocation = { ...invocation, problemCode: 'serving_held' };
      size = responseSizeOf(request, held);
      return held;
    }
    // #130: counted before the dispatch. A refusal is still recorded below, under the
    // tenant and with its problem code, so a tenant's own view shows why it was refused.
    const limit = await enforceRateLimits(env, request, target, opts.address);
    if ('refused' in limit) {
      status = limit.refused.status;
      threw = false;
      invocation = { ...invocation, problemCode: 'rate_limited' };
      size = responseSizeOf(request, limit.refused);
      return limit.refused;
    }
    const send = (to: RouteTarget, req: Request) =>
      dispatch(env, req, to, hostname, fieldCoverageId, signing, trace, opts.depth, opts.signedOnly, opts.lineCaller, handed);
    const sendable = await resendableOf(request, (r) => withRouterBody(r, ctx));
    let response = await send(target, sendable.first);
    // The copy it reached is no longer the one served, and nothing ran: once, and only for the scope this
    // router resolved. Not counted again against the rate limits; the flags below are the answer's that stands.
    if (isScopeMoved(response, target.scopeId)) response = await afterScopeMoved(env, response, target, hostname, sendable, send);
    status = response.status;
    threw = false;
    // #1904: the vertical's record of what ran, for the datapoint — and never for the caller.
    const carried = response.headers.get(INVOCATION_RECORD_HEADER);
    if (carried !== null) invocation = decodeInvocationRecord(carried);
    // The two kick flags below are the vertical's word to this router, read here and never
    // handed on: the intent flag's value is an internal scope id (#3118), not the caller's.
    const intentFlag = response.headers.get(PLATFORM_REQUEST_HEADER);
    const exportsFlag = response.headers.get(EXPORTED_EVENTS_HEADER);
    const moved = response.headers.get(SCOPE_MOVED_HEADER);
    const internal = [
      ...(carried !== null ? [INVOCATION_RECORD_HEADER] : []),
      ...(moved !== null ? [SCOPE_MOVED_HEADER] : []),
      ...(intentFlag !== null ? [PLATFORM_REQUEST_HEADER] : []),
      ...(exportsFlag !== null ? [EXPORTED_EVENTS_HEADER] : []),
    ];
    if (internal.length > 0 || limit.policyHeader) {
      response = withHeaders(response, {
        ...(internal.length > 0 ? { remove: internal } : {}),
        ...(limit.policyHeader ? { set: { [RATE_LIMIT_POLICY_HEADER]: limit.policyHeader } } : {}),
      });
    }
    // The vertical just enqueued a platform intent, or committed an event another vertical
    // imports (#1705), and flagged the response. Kick the control plane out of band so it
    // runs in seconds — after we've returned, never blocking it. Both flags are RESPONSE
    // headers: a request can carry neither to the vertical, because `assertNode` strips every
    // inbound `x-substrat-*`. The kick always names the scope this router resolved; the intent
    // flag's value may name another of the deployment's scopes (a worker serving several under
    // one hostname), which the control plane honours only within the routed scope's tenant
    // and vertical.
    const flags = {
      platformRequests: intentFlag !== null,
      exports: exportsFlag !== null,
    };
    if (ctx && (flags.platformRequests || flags.exports)) {
      ctx.waitUntil(kickDrain(env, target, flags, scopeIdSchema.safeParse(intentFlag).data));
    }
    size = responseSizeOf(request, response);
    return response;
  } finally {
    record(env, target, {
      hostname,
      rayId: request.headers.get('cf-ray'),
      status,
      threw,
      durationMs: Date.now() - startedAt,
      invocation,
      fieldCoverageId,
      fieldCoverageRate,
      wire: signing.outcome,
      traceId: trace.traceId,
      size,
      resolution: opts.resolution,
      ...(handed.deploymentRef ? { deploymentRef: handed.deploymentRef } : {}),
    });
  }
}

export default {
  // `ctx` is optional only so tests can drive `fetch` without a mock context; the runtime
  // always provides one. Without it the kick simply doesn't fire — best-effort, and the
  // sweep is the backstop — so a missing context degrades latency, never correctness.
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    // Fail closed (#966). Without the shared secret every forward would be unsigned,
    // and the verticals refuse an unsigned assertion — so a router deployed without
    // its secret would answer 400 from every vertical and say nothing about why.
    // Refusing here, before any lookup, makes the half-provisioned router the one
    // thing that is loud: nothing is dispatched, and the log names the missing key.
    // celld hands the request directly to a private supervisor with no shared credential.
    if (!env.ROUTER_SECRET && typeof env.regionDispatch !== 'function') {
      console.error('router: ROUTER_SECRET is not configured — refusing to dispatch');
      return answerProblem(500, 'This router is not configured.');
    }

    const hostname = new URL(request.url).hostname;

    let resolution: RouteResolution | undefined;
    const target = await resolverFor(env, (r) => (resolution = r))(hostname);
    if (!target) {
      // Unknown, non-active lifecycle, still validating, or failed — all the same from outside. Which of
      // those it is belongs in the console, not in a response to an anonymous caller.
      // Not metered either: with no resolved tenant there is no index to write under.
      // A vertical answers a scope-gate refusal with this same detail (#113), so a request that
      // raced a suspension reads exactly as one refused here.
      return answerProblem(404, NO_APPLICATION_DETAIL);
    }

    return serveRouted(env, request, target, hostname, ctx, { resolution });
  },
};

/** D-83 (#3530): whether this router answers an environment with no pair from its recording. Off unless `on`. */
function recordedPeerCallsOf(env: Pick<Env, 'ENVIRONMENT_RECORDED_PEER_CALLS'>): { recorded?: boolean } {
  return env.ENVIRONMENT_RECORDED_PEER_CALLS === 'on' ? { recorded: true } : {};
}

/**
 * Answer ONE peer call from the recording a named environment was given for an app with no pair (D-83,
 * #3530): the recorded result of the first entry with the call's operation and input, or a refusal that
 * says the recording holds no such call. Nothing is dispatched, so no instance of the target app runs,
 * and a call made for a person is refused: a recording answers as the app, and no one verified the
 * person. One log line names the outcome, the environment and the operation, never an input or a result.
 */
async function answerRecordedPeerCall(
  caller: PeerCaller,
  request: { operation: string; input?: unknown; onBehalf?: unknown },
  decision: Extract<PeerCallDecision, { outcome: 'recorded' }>,
): Promise<PeerCallOutcome> {
  const line = (answered: boolean): void =>
    console.log(JSON.stringify({
      router: 'peer-recorded', answered, tenantId: caller.tenantId, caller: caller.vertical, scopeId: caller.scopeId,
      environment: decision.environment, target: decision.vertical, operation: request.operation,
    }));
  if (request.onBehalf !== undefined) {
    line(false);
    return {
      ok: false, status: 403, code: 'forbidden',
      message: `'${caller.vertical}' is calling from its environment '${decision.environment}', which '${decision.vertical}' answers ` +
        'from a recording: a call made for a person cannot be answered from one.',
    };
  }
  const answer = await answerFromPeerRecording(decision.recording, request.operation, request.input);
  line(answer.recorded);
  if (!answer.recorded) {
    return {
      ok: false, status: 404, code: 'not_found',
      message: `'${caller.vertical}' is calling from its environment '${decision.environment}', which '${decision.vertical}' answers ` +
        `from a recording, and the recording holds no call to '${request.operation}' with this input. Nothing was sent to ` +
        `'${decision.vertical}' (D-83): record the call, or give '${decision.vertical}' an environment '${decision.pair}'.`,
    };
  }
  return { ok: true, result: answer.result };
}

/**
 * Place ONE peer call (#1706) — the whole decision, as a pure function over the env.
 *
 * It lives here rather than in the `WorkerEntrypoint` class for a reason worth keeping: the
 * router's tests run in plain node, and `cloudflare:workers` cannot be imported there. The
 * class (`src/peer-calls.ts`) is a three-line shell around this, so what is tested is what
 * runs, and the runtime import stays out of every module a test loads.
 *
 * The caller is NOT a parameter a request can influence: the egress worker builds it from
 * the dispatch parameters this router set when it dispatched the caller, and this function
 * parses them. What the peer may then DO — which operation, holding which keys — is the
 * target scope's own door (#1714). This decides only who is calling, which instance answers,
 * and whether the chain has gone on too long.
 */
export async function handlePeerCall(
  env: Env,
  rawCaller: unknown,
  rawRequest: unknown,
  /**
   * #2192: what egress passes beside the caller — the calling request's id, the caller's own
   * claim. Read only as one ULID and only ever written onto the target's line as its parent;
   * it decides nothing here. #3368: and the calling request's `traceparent`, continued below. D-90:
   * the control plane adds `queued: true` for a call it places from a scope's queue.
   */
  rawContext?: unknown,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<PeerCallOutcome> {
  const secret = env.PLATFORM_SECRET;
  if (!secret) {
    // Fail closed and loudly, as the fetch handler does for ROUTER_SECRET: without it the
    // target's `/internal` gate refuses every call, and the silence would look like a
    // vertical's bug rather than a half-provisioned router.
    console.error('router: PLATFORM_SECRET is not configured — refusing every peer call');
    return { ok: false, status: 503, code: 'unavailable', message: 'this router is not configured for peer calls' };
  }
  const caller: PeerCaller = peerCaller.parse(rawCaller);
  const request = peerCallRequest.parse(rawRequest);
  // D-96 (#3436): only a call made as the app is a person question. A call for a person goes back to
  // the install it serves as any named call does, so the resolver is not told what it serves.
  const { serving: _serving, ...unserving } = caller;
  const resolveAs = request.onBehalf === undefined ? caller : unserving;
  const personCall = request.onBehalf !== undefined;
  // D-89: the target is the app the call names, or the contract, which stands for the install the
  // caller's own install is bound to for it.
  const named = request.contract ?? request.vertical!;
  const decision = await createPeerCallResolver(env.CONTROL_PLANE, peerReadModelOf(env, ctx), recordedPeerCallsOf(env))(resolveAs, named, request.scopeId, personCall);
  if (decision.outcome === 'refused') {
    return {
      ok: false,
      status: STATUS_BY_CODE[decision.code] ?? 403,
      code: decision.code,
      message: decision.message,
    };
  }
  if (decision.outcome === 'recorded') {
    // A recording holds calls by app and operation; a call naming a contract and a member has none of its own.
    if (request.contract !== undefined) {
      return { ok: false, status: 404, code: 'not_found', message: `a recording answers calls naming an app, and this one names ${request.contract}` };
    }
    return answerRecordedPeerCall(caller, request, decision);
  }
  // D-89: a call naming a contract names one of its members, and runs the operation the target offers it
  // through. The platform's own question (`PEER_CLIENT_OPERATION`) is no member and passes as it is.
  let operation = request.operation;
  if (request.contract !== undefined && operation !== PEER_CLIENT_OPERATION) {
    const offered = decision.operations !== undefined && Object.hasOwn(decision.operations, operation) ? decision.operations[operation] : undefined;
    if (offered === undefined) {
      return {
        ok: false,
        status: 404,
        code: 'not_found',
        message: `'${decision.vertical}' offers no member '${operation}' of ${request.contract}`,
      };
    }
    operation = offered;
  }
  if (!env.DISPATCH) {
    return { ok: false, status: 503, code: 'unavailable', message: 'this router cannot dispatch peer calls' };
  }
  type Dispatched = Extract<PeerCallDecision, { outcome: 'dispatch' }>;
  const sendTo = async (decision: Dispatched): Promise<Response | PeerCallOutcome> => {
    // The TARGET's own dispatch parameters, one hop deeper: a call the target makes while
    // serving this one carries `depth + 1`, which is what makes A→B→A terminate.
    const policy: OutboundPolicy = {
      slug: decision.vertical,
      tenant: decision.tenantId,
      hosts: decision.outboundHosts,
      scope: decision.scopeId,
      calls: decision.calls,
      stores: null,
      depth: decision.depth,
      // Production's call only ever dispatches to a primary instance — the resolver refuses any
      // other target (`resolveVerticalInstanceFrom`). A named environment's call dispatches to the
      // same environment of the target (D-83, #3530 step 5), which is not an install: no outbound
      // effects (#2005), and no hostname of its own to write to, as for a preview.
      primary: decision.environment === null,
      // D-96: only a call made for a person makes the target a dependent serving the caller's install.
      ...(request.onBehalf === undefined ? {} : { serving: { vertical: caller.vertical, scopeId: caller.scopeId } }),
    };
    const target = env.DISPATCH!.get(decision.deploymentRef, {}, { outbound: { OUTBOUND_POLICY: policy } });
    const parent = parentRequestIdOf(
      rawContext !== null && typeof rawContext === 'object' ? (rawContext as { parentInvocationId?: unknown }).parentInvocationId : undefined,
    );
    const traceparent = traceparentFor(rawContext);
    // D-90. `queued` is the control plane's word, for a named environment's queued call it has this
    // router place; egress builds its own context and never says it.
    const queued = rawContext !== null && typeof rawContext === 'object' && (rawContext as { queued?: unknown }).queued === true;
    const heldToQueries = env.PEER_CALLS_QUERY_ONLY === 'on' && !queued && request.onBehalf === undefined;
    // D-96: a person's call between two apps of one owner, as the directory says it, may write there.
    // Said only beside a person's token: a call as the app is judged by D-90 above, whoever owns it.
    const oneOwner = personCall && decision.oneOwner === true;
    const boundHost = personCall && decision.boundHost === true;
    // A fresh Request per attempt: a POST body is a stream and is consumed by the first one.
    const unsigned = (): Request =>
      new Request('https://vertical/internal/vertical-invoke', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          // The same wire constant `kickDrain` sends. A public request can never carry it — this
          // router strips every `x-substrat-*` header before it forwards one.
          [PLATFORM_SECRET_HEADER]: secret,
          // #2192: for the target's line, which the target writes behind the secret above: its own
          // slug, as the routed path asserts it, and the calling request's id. Headers, not body
          // fields, so a target built before them ignores them where its strict body would refuse.
          'x-substrat-vertical': decision.vertical,
          ...(parent ? { [PARENT_REQUEST_ID_HEADER]: parent } : {}),
          ...(heldToQueries ? { [PEER_CALL_HOLD_HEADER]: PEER_CALL_HOLD_QUERY } : {}),
          ...(oneOwner ? { [PEER_CALL_OWNER_HEADER]: PEER_CALL_ONE_OWNER } : {}),
          // For the target's line only, so the D-90 read counts it queued; it starts no process there.
          ...(queued ? { [PEER_CALL_PLACED_HEADER]: PEER_CALL_PLACED_QUEUE } : {}),
          [TRACEPARENT_HEADER]: traceparent,
        },
        body: JSON.stringify({
          // `tenantSlug` from the directory read, never from the caller's dispatch parameters.
          caller: {
            vertical: caller.vertical,
            scope: caller.scopeId,
            ...(decision.callerTenantSlug ? { tenantSlug: decision.callerTenantSlug } : {}),
            // Both versions of the envelope bind the body. An older door strips unknown fields inside caller.
            ...(oneOwner || boundHost ? {
              personWrite: { ...(oneOwner ? { oneOwner: true } : {}), ...(boundHost ? { boundHost: true } : {}) },
            } : {}),
          },
          // D-96: the resolver reached the target only as the install this caller serves. A field of
          // the body, never of `caller`: the door's body is strict, so a door from before it answers 400
          // and runs nothing, where one inside `caller` would be dropped and the call judged by `peers`.
          ...(decision.asks === 'person' ? { asks: 'person' } : {}),
          tenantId: decision.tenantId,
          scopeId: decision.scopeId,
          operation,
          ...(request.input === undefined ? {} : { input: request.input }),
          ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
          // #3161: the person the call is made for, as a token only the TARGET verifies. Passed on
          // unread and never logged; WHO is calling stays the dispatch's, above.
          ...(request.onBehalf === undefined ? {} : { onBehalf: request.onBehalf }),
        }),
      });
    // RFC wire-signing step 2: the router signs the calls it makes itself (`iss` router, `kind` call),
    // beside the legacy credential, for the target deployment and the scope the resolver chose, and
    // binding the exact body. Signed per attempt, so the retry below carries a fresh nonce.
    // The signer's count (RFC §8) is written per attempt by `routerCall`: a route's rides its request
    // line, a peer invocation has its own, whatever the outcome, and a failure writes the alarm.
    // K-66: on version 2 the caller is the dispatch's (`caller`, never the request's), and the actor is
    // `app` or the digest of the very `onBehalf` token the body carries.
    const signer = routerSignerOf(env);
    const invocation = (): Promise<Request> =>
      routerCall({
        signer,
        unsigned,
        withhold: env.WIRE_LEGACY_WITHHOLD,
        claims: { iss: 'router', kind: 'call', aud: decision.deploymentRef, tenantId: decision.tenantId, scopeId: decision.scopeId, vertical: decision.vertical },
        identity: { row: 'peer', callerApp: caller.vertical, callerScope: caller.scopeId, ...(request.onBehalf ? { onBehalfToken: request.onBehalf.token } : {}) },
      });
    // A call the router is set to sign as version 2 and cannot: nothing was sent, and a retry by the
    // caller meets the same setting, so it is `unavailable` with no hint to retry.
    const unsignable = (e: WireVersionRefused): PeerCallOutcome => ({
      ok: false,
      status: 503,
      code: 'unavailable',
      message: `this router could not sign the call to '${decision.vertical}' (${e.reason}). Nothing was sent.`,
    });
    // The same bounded retry the public path takes, and for the same K-29 propagation gap
    // (#1719 review). Two differences, both in this path's favour: a peer call is always
    // replayable, because `Worker not found` is raised by the dispatch before the target's
    // code runs — nothing happened to repeat — and a redelivery would meet the idempotency
    // key besides. And an escape here is worse than a 502: this is an RPC entrypoint, so an
    // exception crosses to egress as an opaque failure with no code for the caller to read,
    // which is why the last resort is a structured `unavailable` rather than a throw.
    try {
      return await sendRouterCall(decision.deploymentRef, target, invocation);
    } catch (e) {
      if (e instanceof WireVersionRefused) return unsignable(e);
      if (!isTransientDispatchFailure(e)) throw e;
      try {
        return await sendRouterCall(decision.deploymentRef, target, invocation);
      } catch (retryError) {
        if (retryError instanceof WireVersionRefused) return unsignable(retryError);
        if (!isTransientDispatchFailure(retryError)) throw retryError;
        console.error(
          `router: peer call target '${decision.vertical}' not found on retry ` +
            `(scope ${decision.scopeId}, caller '${caller.vertical}')`,
        );
        return {
          ok: false,
          status: 503,
          code: 'unavailable',
          message:
            `app '${decision.vertical}' is installed in this tenant but its deployment did not ` +
            `answer — this is usually a deploy still propagating. Nothing ran; retry.`,
        };
      }
    }
  };
  let sent = await sendTo(decision);
  if (!(sent instanceof Response)) return sent;
  // The target's copy is no longer the one served, and nothing ran (`src/scope-moved.ts`): once, for the scope
  // this router resolved, the directory is asked again, and another script serving it gets the call once more.
  // The call is held whole, so it can always be sent again.
  if (isScopeMoved(sent, decision.scopeId)) {
    // Nothing ran, and it passes in seconds: never a final refusal by the target's rules.
    const notNow = async (answer: Response, done: ScopeMovedDone, to: string | null): Promise<PeerCallOutcome> => {
      await answer.body?.cancel().catch(() => undefined);
      scopeMovedLine({ path: 'peer', scopeId: decision.scopeId, from: decision.deploymentRef, to, done });
      return { ok: false, status: 503, code: 'unavailable', message: `app '${decision.vertical}' is being moved; nothing ran; try again` };
    };
    const hold = scopeMovedHoldKey(`c:${caller.tenantId}:${caller.scopeId}:${named}:${decision.scopeId}`);
    if (routeMemory.get(hold, Date.now())) return notNow(sent, 'held', null);
    const elsewhere = (d: PeerCallDecision) =>
      d.outcome === 'dispatch' && d.tenantId === decision.tenantId && d.scopeId === decision.scopeId && d.deploymentRef !== decision.deploymentRef;
    const fresh = await createPeerCallResolver(env.CONTROL_PLANE, peerReadModelOf(env, ctx), recordedPeerCallsOf(env))(resolveAs, named, request.scopeId, personCall, true, elsewhere).catch(() => undefined);
    if (!fresh || !elsewhere(fresh) || fresh.outcome !== 'dispatch') {
      routeMemory.set(hold, true, Date.now() + SCOPE_MOVED_HOLD_MS);
      return notNow(sent, fresh ? 'not-moved' : 'unanswered', null);
    }
    await sent.body?.cancel().catch(() => undefined);
    scopeMovedLine({ path: 'peer', scopeId: decision.scopeId, from: decision.deploymentRef, to: fresh.deploymentRef, done: 'sent-again' });
    sent = await sendTo(fresh);
    if (!(sent instanceof Response)) return sent;
    if (isScopeMoved(sent, decision.scopeId)) return notNow(sent, 'moved-again', fresh.deploymentRef);
  }
  const response = sent;
  const body = (await response.json().catch(() => null)) as { result?: unknown; detail?: unknown } | null;
  if (!response.ok) {
    const message =
      typeof body?.detail === 'string'
        ? body.detail
        : response.status === 500
          ? 'internal error'
          : `the call was refused (${response.status})`;
    const targetCode = problemCodeOf(body);
    // The platform's own credential at the target's door is no refusal of this call: a 401, or a 403
    // naming no taxonomy code (the `/internal/*` gate's answer to a stale or missing secret). Say
    // `unavailable`, so the caller's drain keeps the request pending and a corrected secret recovers it.
    if (response.status === 401 || (response.status === 403 && targetCode === undefined)) {
      return { ok: false, status: response.status, code: 'unavailable', message };
    }
    // A final refusal keeps the code the target's door gave it, so the caller can read why.
    return {
      ok: false,
      status: response.status,
      code: targetCode ?? 'refused',
      message,
    };
  }
  const parsed = peerCallResponse.safeParse(body);
  if (!parsed.success) {
    return { ok: false, status: 502, code: 'unavailable', message: 'peer target returned an invalid operation response; redeploy the target' };
  }
  return { ok: true, result: parsed.data.result };
}

/**
 * Deliver ONE forwarded MCP call on the platform's internal line (#3360, decision 2) — as
 * `handlePeerCall` is, the whole of it here so the node tests reach what runs; `PeerCalls.mcp` is
 * the entrypoint around it, reached through the egress worker's existing `PEER_CALLS` binding.
 *
 * WHETHER and WHERE are `decideMcpLine` (`src/mcp-line.ts`), the one place the tenant check and the
 * resource check live. This only carries the answer out: a fresh request to the resource, carrying
 * the MCP client's headers and nothing else of the master's, served by `serveRouted` — the public
 * path, so the target's platform entry, request wrapper, bearer verifier and `mountMcp`'s ceiling
 * all run as for a request off the internet — one chain hop deeper than the caller. The answer is
 * the target's response as the public path hands it back.
 *
 * It goes on the K-66 envelope ALONE: a version 2 route the router signs for the target's deployment
 * and scope, with no shared router credential and no legacy node beside it, so the line is no new
 * caller of the credential K-58 retires. The target's entry admits it in `dual` and `signed-only`
 * (a deployment still `legacy-only` refuses it), and a delivery the router cannot sign so is refused,
 * never sent another way. The route row names no caller (K-66's closed table); the tenant check is
 * the router's, on the caller the dispatch proved.
 *
 * `rawCaller` is the egress worker's reading of the dispatch parameters this router set when it
 * dispatched the master; nothing in the request says who is calling.
 */
export async function handleMcpLine(
  env: Env,
  rawCaller: unknown,
  request: Request,
  ctx?: ExecutionContext,
): Promise<Response> {
  const refuse = (status: number, code: 'validation_failed' | 'forbidden' | 'not_found' | 'unavailable', detail: string): Response =>
    sizedJson(toProblem(substratError(code, detail)), { status, headers: { 'content-type': PROBLEM_CONTENT_TYPE } });
  // Off is first, before anything is parsed or read: with the switch off the line does not exist.
  if (env.MCP_LINE !== 'on') return refuse(503, 'unavailable', 'the internal MCP line is not open in this environment (#3360)');
  // The line delivers on the K-66 envelope alone, never the shared credential K-58 retires, so it
  // opens only where the router signs (`WIRE_SIGN`, a person's switch). Asked here as well as at the
  // dispatch, so a closed router reads nothing.
  if (routerSignerOf(env) === null) {
    return refuse(503, 'unavailable', 'the internal MCP line needs this router to sign substrat-wire/2, and it does not (#3360)');
  }
  const caller = mcpLineCaller.safeParse(rawCaller);
  if (!caller.success) {
    // Egress sends the caller from the dispatch parameters; one that does not parse names nobody.
    return refuse(403, 'forbidden', 'the MCP line refused a call that carries no caller identity (#3360)');
  }
  if (request.method !== 'POST') return refuse(400, 'validation_failed', 'the MCP line carries an MCP POST and nothing else (#3360)');

  const decision = await decideMcpLine(
    caller.data,
    { resource: request.headers.get(MCP_LINE_RESOURCE_HEADER), authorization: request.headers.get('authorization') },
    resolverFor(env, () => undefined),
  );
  if (decision.outcome === 'refused') {
    // The reason, never the token or the resource: the log says which gate, the caller its words.
    console.log(JSON.stringify({
      router: 'mcp-line',
      outcome: 'refused',
      reason: decision.reason,
      tenantId: caller.data.tenantId,
      caller: caller.data.vertical,
      scopeId: caller.data.scopeId,
    }));
    return refuse(decision.status, decision.code, decision.message);
  }

  const headers = new Headers();
  for (const name of MCP_LINE_FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // `duplex: 'half'` is what the Fetch standard asks of a stream body; workerd's types omit it.
  const delivered = new Request(decision.resource, { method: 'POST', headers, body: request.body, duplex: 'half' } as RequestInit);
  // #4149 (K-66 amended): the envelope names the master's app and scope as the dispatch proved them,
  // and the person as the digest of the very bearer delivered, so the target can hold the envelope
  // to its token.
  const token = bearerTokenOf(request.headers.get('authorization'));
  const lineCaller: RouterCallIdentity | undefined =
    token !== null
      ? { row: 'peer', callerApp: caller.data.vertical, callerScope: caller.data.scopeId, onBehalfToken: token }
      : undefined;
  return serveRouted(env, delivered, decision.target, decision.hostname, ctx, {
    depth: decision.depth,
    // Counted per calling instance, never in the target's one anonymous budget.
    address: `mcp-line:${caller.data.tenantId}:${caller.data.scopeId}`,
    signedOnly: true,
    ...(lineCaller ? { lineCaller } : {}),
  });
}

/**
 * Carry ONE message from an app's delivery broker to another app's broker in the same tenant (K-74,
 * #3469) — the whole decision, as `handlePeerCall` is, so the node tests reach what runs. The router
 * stores nothing: it names the caller, resolves the receiving instance, and hands the message on.
 *
 * **Who is calling is the dispatch's, never the message's.** `rawCaller` is a peer call's caller, the
 * dispatch parameters the egress worker read, so the calling app, its tenant and its scope are as
 * strong as on a peer call. The message names the sending scope, and it must be the dispatch's own:
 * a message naming any other is refused before anything is read, so a fork or a preview of an app
 * cannot relay as its primary instance. The peer resolver's gates 3 and 4 then hold that scope to a
 * live primary instance of the calling app in this tenant (#2005), exactly as for a peer call. The
 * envelope's K-66 lines (`caller`) are written here from those facts; the handoff is strict, so the
 * sender has no field to put them in.
 *
 * **What admits the message is each end's own declaration**, as on #1705's path. A request is an
 * outgoing call, so the caller must declare the target in `substrat.calls`, exactly as a peer call.
 * An event is not: the sending broker has already read it through the producer's own export read,
 * and the receiving scope's import door admits the producer as a peer. A reply answers a request the
 * requesting broker recorded, and that broker refuses one from any app the request did not go to.
 *
 * **A mixed fleet.** A receiving deployment that predates the door, or runs no broker, answers 404:
 * `no-broker`, which the sender settles rather than retries, since the existing path still carries
 * the message there. A transient failure is `{ ok: false }`, which the sender retries; an answer is final.
 */
export async function handleBrokerRelay(
  env: Env,
  rawCaller: unknown,
  rawHandoff: unknown,
): Promise<BrokerRelayOutcome> {
  const secret = env.PLATFORM_SECRET;
  if (!secret) {
    console.error('router: PLATFORM_SECRET is not configured — refusing every broker relay');
    return { ok: false, status: 503, message: 'this router is not configured for broker relays' };
  }
  const caller: PeerCaller = peerCaller.parse(rawCaller);
  const parsed = relayHandoff.safeParse(rawHandoff);
  if (!parsed.success) return refusedRelay('the handoff names one receiving app and one well-formed message');
  const handoff = parsed.data;
  // The sending scope is the dispatch's, never only the message's word: gates 3 and 4 below judge the
  // dispatch's scope, so a message naming another (a fork naming its primary) would borrow its standing.
  if (handoff.message.scopeId !== caller.scopeId) {
    return refusedRelay(`the message names scope ${handoff.message.scopeId}, but this call was dispatched for scope ${caller.scopeId}`);
  }
  return carryRelay(env, secret, caller, handoff);
}

/**
 * Everything the relay decides once it knows who is calling: the same for the egress path above and
 * the supervisor's (`supervisor-relay.ts`, #3491). `caller` is the router's own fact about the
 * caller, never the sender's word, and its `scopeId` is the message's: both callers hold the two
 * equal before they get here, so the K-66 lines below are written from what the router verified.
 */
export async function carryRelay(
  env: Env,
  secret: string,
  caller: PeerCaller,
  handoff: RelayHandoff,
): Promise<BrokerRelayOutcome> {
  if (handoff.message.scopeId !== caller.scopeId) {
    return refusedRelay(`the message names scope ${handoff.message.scopeId}, but its caller is scope ${caller.scopeId}`);
  }
  // Asked as a peer call asks, so the two share one remembered answer per key; a recorded one is refused below.
  const decision = await createPeerCallResolver(env.CONTROL_PLANE, peerReadModelOf(env), recordedPeerCallsOf(env))(
    {
      ...caller,
      // A request is an outgoing call and is held to `substrat.calls`. An event or a reply is not a
      // call the sender chose to make (see above), so the declaration does not apply to it.
      calls: handoff.message.kind === 'request' ? caller.calls : [handoff.to],
    },
    handoff.to,
  );
  if (decision.outcome === 'refused') {
    if (decision.code === 'unavailable') return { ok: false, status: 503, message: decision.message };
    return refusedRelay(decision.message);
  }
  // A recording answers calls, never a relayed message.
  if (decision.outcome === 'recorded') return refusedRelay(previewCallerMessage(caller.vertical));
  // D-83 (#3530): a named environment's broker relays to the broker of its pair, by the peer call's one
  // rule, only while this router is switched to (`ENVIRONMENT_BROKER_RELAY`). Off, it is refused as every
  // scope that is not an install was before: its broker relays to no other app.
  if (decision.environment !== null && env.ENVIRONMENT_BROKER_RELAY !== 'on') return refusedRelay(previewCallerMessage(caller.vertical));
  // #3491: and only from an environment the directory gives connections of its own (`connectionReachIn`
  // `own`), the rule that told its scope to hand off to a broker at all. An environment given none, or
  // taken back to none with messages still owed, sends nothing, whatever the sender claims.
  if (decision.environment !== null && decision.callerReach !== 'own') {
    return refusedRelay(
      `'${caller.vertical}' relays nothing from its environment '${decision.environment}': only an environment given ` +
        `connections of its own runs a broker (substrat environment effects ${decision.environment} own-connections)`,
    );
  }
  if (!env.DISPATCH) return { ok: false, status: 503, message: 'this router cannot dispatch broker relays' };
  const envelope = relayEnvelope.parse({
    tenantId: decision.tenantId,
    caller: { app: caller.vertical, scopeId: handoff.message.scopeId, actor: 'app' },
    target: {
      app: decision.vertical,
      scopeId: decision.scopeId,
      // The pair's environment, so the receiving deployment hands it to that environment's broker.
      ...(decision.targetEnvironment !== undefined ? { environment: decision.targetEnvironment } : {}),
    },
    message: handoff.message,
  });
  const policy: OutboundPolicy = {
    slug: decision.vertical,
    tenant: decision.tenantId,
    hosts: decision.outboundHosts,
    scope: decision.scopeId,
    calls: decision.calls,
    stores: null,
    depth: decision.depth,
    // A pair in a named environment is no install (#2005): what it does in turn causes no outside effects.
    primary: decision.environment === null,
  };
  const target = env.DISPATCH.get(decision.deploymentRef, {}, { outbound: { OUTBOUND_POLICY: policy } });
  const body = JSON.stringify(envelope);
  const unsigned = (): Request =>
    new Request(`https://vertical${BROKER_RELAY_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [PLATFORM_SECRET_HEADER]: secret,
        'x-substrat-vertical': decision.vertical,
      },
      body,
    });
  // K-66: on version 2 the caller is the dispatch's app and scope (the message's scope was held to it
  // above), acting as itself, which is what the relay envelope's `caller` says.
  const signer = routerSignerOf(env);
  const invocation = (): Promise<Request> =>
    routerCall({
      signer,
      unsigned,
      withhold: env.WIRE_LEGACY_WITHHOLD,
      claims: { iss: 'router', kind: 'call', aud: decision.deploymentRef, tenantId: decision.tenantId, scopeId: decision.scopeId, vertical: decision.vertical },
      identity: { row: 'peer', callerApp: caller.vertical, callerScope: caller.scopeId },
    });
  // The one retry a peer call takes, for the same K-29 gap: `Worker not found` is raised before the
  // target's code runs. Past it a failure is the sender's to retry, and the receiver drops the repeat.
  let response: Response;
  try {
    try {
      response = await sendRouterCall(decision.deploymentRef, target, invocation);
    } catch (e) {
      if (!isTransientDispatchFailure(e)) throw e;
      response = await sendRouterCall(decision.deploymentRef, target, invocation);
    }
  } catch (e) {
    // Not sent at all: the sending broker retries, and meets the same setting until it changes.
    if (e instanceof WireVersionRefused) return { ok: false, status: 503, message: `this router could not sign the relay (${e.reason}). Nothing was sent.` };
    return { ok: false, status: 503, message: `the receiving deployment did not answer: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return { ok: true, answer: { outcome: 'no-broker' } };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { ok: false, status: response.status >= 500 ? response.status : 502, message: `the receiving broker answered ${response.status}` };
  }
  const answer = relayAnswer.safeParse(await response.json().catch(() => null));
  if (!answer.success) return { ok: false, status: 502, message: 'the receiving broker answered something other than a relay answer' };
  return { ok: true, answer: answer.data };
}

export const refusedRelay = (message: string): BrokerRelayOutcome => ({ ok: true, answer: { outcome: 'refused', reason: 'forbidden', message } });

/** What the relay entrypoint answers: a final answer, or a failure the sending broker retries. */
export type BrokerRelayOutcome = { ok: true; answer: RelayAnswer } | { ok: false; status: number; message: string };

/** What the entrypoint answers: a result, or a refusal with the status the caller sees. */
export type PeerCallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; status: number; code: string; message: string };

/** One mapping from the resolver's refusal to a status, so egress renders it consistently. */
const STATUS_BY_CODE: Record<string, number> = {
  not_found: 404,
  conflict: 409,
  forbidden: 403,
  unavailable: 503,
};

/**
 * D-91: what the egress worker needs to run a connector's call through its gate, when the script it goes to
 * runs on the platform's host by the directory's own record (`deploymentPlatformHost`, written by the uploader
 * from what it sent). Undefined for a script of the app's own. The build is not judged here: the egress worker
 * does, against its own table. A read that fails, or a record of another app, is `'unknown'`, never undefined.
 */
async function connectorHostRelease(env: Env, target: { deploymentRef: string; slug: string; tenantId: string }): Promise<OutboundPolicy['hostRelease']> {
  try {
    const record = await createDeploymentHostReader(env.CONTROL_PLANE)(target.deploymentRef);
    if (!record) return undefined;
    if (record.verticalSlug !== target.slug) return 'unknown';
    if (record.digest === null) return undefined;
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as {
      egressPolicyOf(tenantId: string, vertical: string): Promise<unknown>;
    };
    return { digest: record.digest, egressPolicy: egressPolicyAnswerOf(await directory.egressPolicyOf(target.tenantId, target.slug)) };
  } catch (error) {
    console.warn(`connector call: what ${target.deploymentRef} runs on could not be read (${error instanceof Error ? error.message : String(error)})`);
    return 'unknown';
  }
}

/**
 * Place ONE connector call (vertical-connectors.md §6.3): the control plane's call into a
 * vertical's connector code, dispatched here because only this worker's `DISPATCH` carries an
 * outbound policy to the egress worker. The control plane could reach the same deployment through
 * its own dispatch binding, and the connector would then reach any host.
 *
 * Like `handlePeerCall`, it lives here so the node tests reach it; `src/connector-calls.ts` is the
 * three-line `WorkerEntrypoint` around it.
 */
export async function handleConnectorCall(
  env: Env,
  rawTarget: unknown,
  rawRequest: unknown,
  /** #3368: `{ traceparent }`, the trace the control plane makes the call under. Optional. */
  rawContext?: unknown,
): Promise<ConnectorCallTransportResult> {
  const secret = env.PLATFORM_SECRET;
  if (!secret) {
    // Without it the vertical's `/internal` gate refuses every call; fail here, and say why.
    console.error('router: PLATFORM_SECRET is not configured — refusing every connector call');
    return { status: 503, body: { error: 'this router is not configured for connector calls' } };
  }
  if (!env.DISPATCH) {
    console.error('router: DISPATCH is not bound — refusing every connector call');
    return { status: 503, body: { error: 'this router cannot dispatch connector calls' } };
  }
  const parsedTarget = connectorCallTarget.safeParse(rawTarget);
  if (!parsedTarget.success) return refusedShape('target', parsedTarget.error.issues);
  const parsedRequest = connectorCallRequest.safeParse(rawRequest);
  if (!parsedRequest.success) return refusedShape('request', parsedRequest.error.issues);
  const target = parsedTarget.data;
  const request = parsedRequest.data;

  // The control plane is the only caller (the entrypoint is reachable through its service binding
  // alone), so this is not a trust boundary. It is still refused rather than trusted: a target and a
  // request that disagree on the tenant or the scope would hand one tenant's credential, or one
  // scope's binding, to code dispatched under another's policy, and nothing downstream would notice.
  const incoherent = incoherenceOf(target, request);
  if (incoherent) return { status: 400, body: { error: `connector call refused: ${incoherent}` } };

  const hostRelease = await connectorHostRelease(env, target);
  const policy: OutboundPolicy = {
    slug: target.slug,
    tenant: target.tenantId,
    hosts: target.hosts,
    ...(hostRelease === undefined ? {} : { hostRelease }),
    // A probe (probe, probe-candidate) serves no scope. `scope` is a string on the
    // policy, and egress reads an empty one as "no identity": a peer call or a store call from it is
    // refused, and a relay call carries no caller. Nothing it could name would be truer.
    scope: target.scopeId ?? '',
    // #3476: which connection that call is for, the one identity it has. `incoherenceOf` held it to
    // the target's tenant and app. A probe-candidate has none, since nothing is stored yet: it carries
    // the typed credential sealed instead, where its connector's code is not handed it.
    ...(target.scopeId === null && 'connection' in request ? { connection: request.connection.id } : {}),
    ...(target.candidate !== undefined ? { candidate: target.candidate } : {}),
    ...(target.connectionHost !== undefined ? { connectionHost: target.connectionHost } : {}),
    // A connector makes no peer calls. `[]`, not `null`: `null` is a pre-#1706 version, unenforced.
    calls: [],
    stores: null,
    depth: 0,
    primary: true,
  };
  const deployment = env.DISPATCH.get(target.deploymentRef, {}, { outbound: { OUTBOUND_POLICY: policy } });
  const body = JSON.stringify(request);
  // A connection-level role (a probe, a whole connection's sweep, #3376) changes nothing in the
  // vertical, so it has its own path, which the wire gate holds to no nonce; every scoped role takes
  // the call path and keeps them.
  const path = isConnectionLevel(request) ? CONNECTOR_PROBE_PATH : CONNECTOR_CALL_PATH;
  const traceparent = traceparentFor(rawContext);
  // A fresh Request per attempt: a POST body is a stream and is consumed by the first one.
  const unsigned = (): Request =>
    new Request(`https://vertical${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [PLATFORM_SECRET_HEADER]: secret,
        'x-substrat-vertical': target.slug,
        [TRACEPARENT_HEADER]: traceparent,
      },
      body,
    });
  // K-66: a call the router makes for the platform names no caller, and the actor `platform`.
  const signer = routerSignerOf(env);
  const call = (): Promise<Request> =>
    routerCall({
      signer,
      unsigned,
      withhold: env.WIRE_LEGACY_WITHHOLD,
      claims: {
        iss: 'router',
        kind: 'call',
        aud: target.deploymentRef,
        // The envelope carries a tenant and a scope together or neither, so a probe names neither (the
        // tenant still travels in the signed body); a scoped role always has both, checked above.
        ...(isConnectionLevel(request) ? {} : { tenantId: target.tenantId, scopeId: target.scopeId }),
        vertical: target.slug,
      },
      identity: { row: 'platform' },
    });
  const unsignable = (e: WireVersionRefused): ConnectorCallTransportResult => ({
    status: 503,
    body: { error: `this router could not sign the connector call to '${target.slug}' (${e.reason}). Nothing was sent.` },
  });
  // The one retry `handlePeerCall` takes: `Worker not found` is raised by the dispatch before the
  // vertical's code runs, so nothing happened to repeat. Any other failure is not retried — a sweep
  // that reached the vertical may have landed rows.
  let response: Response;
  try {
    response = await sendRouterCall(target.deploymentRef, deployment, call);
  } catch (e) {
    if (e instanceof WireVersionRefused) return unsignable(e);
    if (!isTransientDispatchFailure(e)) throw e;
    try {
      response = await sendRouterCall(target.deploymentRef, deployment, call);
    } catch (retryError) {
      if (retryError instanceof WireVersionRefused) return unsignable(retryError);
      if (!isTransientDispatchFailure(retryError)) throw retryError;
      console.error(`router: connector call target '${target.slug}' not found on retry (deployment ${target.deploymentRef})`);
      return {
        status: 503,
        body: { error: `the deployment of '${target.slug}' did not answer — usually a deploy still propagating. Nothing ran; retry.` },
      };
    }
  }
  const answered: unknown = await response.json().catch(() => null);
  return { status: response.status, body: answered };
}

/**
 * One call into a first-party connector deployed as its own script (docs/rfc/connector-scripts.md,
 * phase 1): the same dispatch as a vertical's connector call, into a `substrat-connector-*` script
 * instead of a vertical's deployment.
 *
 * What differs from {@link handleConnectorCall}, on purpose. The policy's `hosts` are the
 * connector's declared egress for this call, and its `slug` is the script's name, so the egress
 * worker meters the connector under its own name; the empty scope gives it no identity at the
 * relay, a peer or a store. Nothing is sent but the call: no platform secret, because the script holds
 * nothing a caller could reach through it. Every value it uses arrives in the request, which only the
 * control plane makes. Behind `CONNECTOR_SCRIPT_WIRE`, a role the signed door
 * covers also carries this router's K-58 envelope over the exact bytes sent (§3.5, `connector-script-wire.ts`).
 *
 * Connection-level roles, and one scoped role: a `dispatch` the platform opened everything for
 * (`opened`, #3377), since such a call is handed no door and is answered from what it carries. Its
 * attachments' bytes come beside it, one stream per attachment it declares and in that order, and go
 * on to the script in the call's own body (`connectorCallFrame`), never held here. Every other scoped
 * role needs a door into a scope, which no hop carries.
 */
export async function handleConnectorScriptCall(
  env: Env,
  rawTarget: unknown,
  rawRequest: unknown,
  /** #3368: as {@link handleConnectorCall}'s. */
  rawContext?: unknown,
  /** The bytes of each attachment a `dispatch` declares opened, in the order declared. */
  attachments: readonly ConnectorCallByteStream[] = [],
): Promise<ConnectorCallTransportResult> {
  const refused = async (answer: ConnectorCallTransportResult): Promise<ConnectorCallTransportResult> => {
    // Nobody reads what came beside a refused call: let each sender go.
    for (const stream of attachments) await stream.getReader().cancel().catch(() => {});
    return answer;
  };
  if (!env.DISPATCH) {
    console.error('router: DISPATCH is not bound — refusing every connector script call');
    return refused({ status: 503, body: { error: 'this router cannot dispatch connector calls' } });
  }
  const parsedTarget = connectorScriptCallTarget.safeParse(rawTarget);
  if (!parsedTarget.success) return refused(refusedShape('target', parsedTarget.error.issues));
  const parsedRequest = connectorScriptCallRequest.safeParse(rawRequest);
  if (!parsedRequest.success) return refused(refusedShape('request', parsedRequest.error.issues));
  const target = parsedTarget.data;
  const request = parsedRequest.data;
  // A probe, a whole connection's sweep (phase 2, Planima's), whose answer the control plane lands, and a
  // dispatch that carries what was opened for it. Any other scoped role needs a door into a scope.
  const opened = request.role === 'dispatch' ? request.opened : undefined;
  if (request.role === 'dispatch' && !opened) {
    return refused({ status: 400, body: { error: 'connector call refused: a connector script is handed no door, so a dispatch to one carries what was opened for it (opened)' } });
  }
  // §5.2 (owner decision 2026-12-08): a send crosses only with the nonce the platform claimed for it, which
  // the script's door consumes before anything is sent. Without one, a replayed call is a second message.
  if (request.role === 'send' && request.nonce === undefined) {
    return refused({ status: 400, body: { error: 'connector call refused: a send to a connector script carries the nonce the platform claimed for it (nonce)' } });
  }
  // §5.1 (owner decision 2026-12-08): a reconcile, and a sweep of one connection's scope, cross only with the
  // door the control plane opened for them, which this router signs. A door is the router's to sign, so a
  // request carrying one already is refused, and so is a door asked for any other call. The two roles are
  // named one by one: no other role is given a door by being added to a list.
  const doored = request.role === 'reconcile' || request.role === 'sweep';
  if (doored && (target.door === undefined || ('door' in request && request.door !== undefined))) {
    return refused({ status: 400, body: { error: `connector call refused: a ${request.role} to a connector script carries the door the platform opened for it (target.door), and no door of its own` } });
  }
  if (!doored && target.door !== undefined) {
    return refused({ status: 400, body: { error: `connector call refused: a door is opened for a reconcile or a sweep only, not ${request.role}` } });
  }
  if (
    request.role !== 'probe' &&
    request.role !== 'probe-candidate' &&
    request.role !== 'sweep-connection' &&
    request.role !== 'dispatch' &&
    request.role !== 'send' &&
    request.role !== 'reconcile' &&
    request.role !== 'sweep'
  ) {
    return refused({ status: 400, body: { error: `connector call refused: a connector script serves connection-level calls, a dispatch, a send, a reconcile and a sweep only, not ${request.role}` } });
  }
  // A send's attachments come beside it as a dispatch's opened ones do, one stream per attachment its message names.
  const declared = request.role === 'send' ? request.message.attachments.map((a) => ({ length: a.size })) : (opened?.attachments ?? []);
  if (attachments.length !== declared.length) {
    return refused({ status: 400, body: { error: `connector call refused: the call declares ${declared.length} attachments and ${attachments.length} came beside it` } });
  }
  if (request.role !== 'probe-candidate' && request.connection.tenantId !== target.tenantId) {
    return refused({ status: 400, body: { error: 'connector call refused: the connection belongs to another tenant than the target' } });
  }
  // A candidate is probed before any connection exists, so it belongs to no tenant yet, and egress
  // must not meter it to one.
  if (request.role === 'probe-candidate' && target.tenantId !== null) {
    return refused({ status: 400, body: { error: 'connector call refused: a probe-candidate call belongs to no tenant, and its target names one' } });
  }
  if (target.script !== connectorScriptName(request.provider)) {
    return refused({ status: 400, body: { error: `connector call refused: ${target.script} is not the script of ${request.provider}` } });
  }
  // §5.1: the door the script lands through, signed here for this script, tenant, scope, connection and record.
  let door: ConnectorLandingDoor | undefined;
  if (request.role === 'reconcile' || request.role === 'sweep') {
    const signed = await signLandingDoor(env, {
      script: target.script,
      tenantId: request.connection.tenantId,
      // A sweep is one scope's pass, so its door names that scope and, as its record, the scope's own binding.
      scopeId: request.role === 'sweep' ? request.binding.scopeId : request.scopeId,
      vertical: request.connection.vertical,
      connection: request.connection.id,
      record: request.role === 'sweep' ? request.binding.scopeId : request.record,
      ask: target.door!,
    });
    if (!signed) return refused({ status: 503, body: { error: 'this router cannot sign a landing door (WIRE_SIGN is off, or its key is unset or unusable). Nothing was sent.' } });
    door = signed;
  }
  const policy: OutboundPolicy = {
    slug: target.script,
    tenant: target.tenantId ?? '',
    hosts: target.hosts,
    scope: '',
    // §5.2, §5.1: the one connection a send or a reconcile is made for, which the egress worker hands the
    // platform as the caller of the script's nonce consume and landings, so the script cannot name another's.
    ...(request.role === 'send' || request.role === 'reconcile' || request.role === 'sweep' ? { connection: request.connection.id } : {}),
    calls: [],
    stores: null,
    depth: 0,
    primary: true,
  };
  const script = env.DISPATCH.get(target.script, {}, { outbound: { OUTBOUND_POLICY: policy } });
  // The exact bytes a send's nonce is bound to (§5.2): the parsed call, serialized as the control plane digested it.
  const body = connectorScriptCallBody(door ? { ...request, door } : request);
  const framed = attachments.length > 0;
  // A scoped role takes the call path and a connection-level one the probe path, as a vertical's do.
  const path = request.role === 'dispatch' || request.role === 'reconcile' || request.role === 'sweep' ? CONNECTOR_CALL_PATH : CONNECTOR_PROBE_PATH;
  // The signed door (§3.5), behind its switch: a covered role's envelope over the exact bytes sent. A covered
  // role carries no attachments, so a framed call is never signed.
  const wire = connectorScriptWireOn(env);
  const signing: ConnectorScriptSigning | null = wire
    ? framed
      ? { signed: false, reason: 'uncovered' }
      : await signConnectorScriptCall(env, { script: target.script, role: request.role, path, body })
    : null;
  const headers = {
    'content-type': framed ? CONNECTOR_CALL_FRAME_CONTENT_TYPE : 'application/json',
    [TRACEPARENT_HEADER]: traceparentFor(rawContext),
    ...(signing?.signed ? signing.headers : {}),
  };
  const call = () =>
    script.fetch(
      new Request(`https://connector${path}`, {
        method: 'POST',
        headers,
        body: framed ? (connectorCallFrame(body, attachments.map((stream, i) => ({ stream, length: declared[i]!.length }))) as ReadableStream<Uint8Array>) : body,
        // Node's `Request` takes a streamed body only with this; workerd reads past it.
        ...(framed ? { duplex: 'half' } : {}),
      }),
    );
  const notFound = (): ConnectorCallTransportResult => {
    console.error(`router: connector script '${target.script}' not found`);
    if (signing) logConnectorScriptWire({ script: target.script, role: request.role }, signing, null);
    return { status: 503, body: { error: `the connector script '${target.script}' did not answer: it is not deployed, or a deploy is still propagating. Nothing ran.` } };
  };
  // The one retry the vertical path takes, for the same reason: a script not found ran nothing. A framed
  // call is not repeated here, because its streams are read once: the delivery it serves is.
  let response: Response;
  try {
    response = await call();
  } catch (e) {
    if (!isTransientDispatchFailure(e)) throw e;
    if (framed) return notFound();
    try {
      response = await call();
    } catch (retryError) {
      if (!isTransientDispatchFailure(retryError)) throw retryError;
      return notFound();
    }
  }
  if (signing) logConnectorScriptWire({ script: target.script, role: request.role }, signing, response);
  const answered: unknown = await response.json().catch(() => null);
  return { status: response.status, body: answered };
}

/**
 * B16 (owner decision 2026-12-08): ask a first-party connector script what its version declares, before
 * the control plane sends it a credential. A `GET` to `CONNECTOR_DESCRIBE_PATH` with no body, no
 * credential, no tenant and an outbound policy admitting no host: the script answers from its own code
 * and calls nothing. Its answer is handed back as it came, for the control plane to parse; a script that
 * predates the door answers 404 or 405, which declares nothing. A script not deployed is a 503, after the
 * one retry the call takes.
 */
export async function handleConnectorScriptDescribe(env: Env, rawTarget: unknown, rawContext?: unknown): Promise<ConnectorCallTransportResult> {
  if (!env.DISPATCH) {
    console.error('router: DISPATCH is not bound — refusing every connector script call');
    return { status: 503, body: { error: 'this router cannot dispatch connector calls' } };
  }
  const parsedTarget = connectorScriptDescribeTarget.safeParse(rawTarget);
  if (!parsedTarget.success) return refusedShape('target', parsedTarget.error.issues);
  const { script: name } = parsedTarget.data;
  const policy: OutboundPolicy = { slug: name, tenant: '', hosts: [], scope: '', calls: [], stores: null, depth: 0, primary: true };
  const script = env.DISPATCH.get(name, {}, { outbound: { OUTBOUND_POLICY: policy } });
  const call = () => script.fetch(new Request(`https://connector${CONNECTOR_DESCRIBE_PATH}`, { method: 'GET', headers: { [TRACEPARENT_HEADER]: traceparentFor(rawContext) } }));
  let response: Response;
  try {
    response = await call();
  } catch (e) {
    if (!isTransientDispatchFailure(e)) throw e;
    try {
      response = await call();
    } catch (retryError) {
      if (!isTransientDispatchFailure(retryError)) throw retryError;
      return { status: 503, body: { error: `the connector script '${name}' did not answer: it is not deployed, or a deploy is still propagating.` } };
    }
  }
  const answered: unknown = await response.json().catch(() => null);
  return { status: response.status, body: answered };
}

/** A malformed target or request: where, never the values (a request carries a credential). */
function refusedShape(what: 'target' | 'request', issues: readonly { path: PropertyKey[]; message: string }[]): ConnectorCallTransportResult {
  const detail = issues
    .slice(0, 5)
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  return { status: 400, body: { error: `connector call refused: the ${what} is malformed (${detail})` } };
}

/** Why a target and a request do not describe the same call, or null when they do. */
function incoherenceOf(
  target: { slug: string; tenantId: string; scopeId: string | null; candidate?: string; connectionHost?: string },
  request: ConnectorCallRequest,
): string | null {
  // Any other role's credential is a stored connection's, which the policy names instead.
  if (target.candidate !== undefined && request.role !== 'probe-candidate') {
    return `a ${request.role} call tries no typed credential, and its target carries one`;
  }
  if ('connection' in request) {
    if (request.connection.tenantId !== target.tenantId) return 'the connection belongs to another tenant than the target';
    if (request.connection.vertical !== target.slug) return 'the connection belongs to another app than the target';
  }
  // #4846: the host must be one the credential in this very request names, so one connection's address
  // is never opened for a call that carries another's.
  if (target.connectionHost !== undefined) {
    const carried = 'connection' in request ? request.connection.secret : request.secret;
    if (!Object.values(carried).some((value) => hostTyped(value) === target.connectionHost)) {
      return 'the target names a host that no field of the connection holds';
    }
  }
  // One shape per role: a connection-level role names no scope, and every other role names exactly
  // the target's.
  if (isConnectionLevel(request)) {
    return target.scopeId === null ? null : `a ${request.role} call is connection-level, and its target names a scope`;
  }
  if (target.scopeId === null) return `a ${request.role} call is scoped, and its target names no scope`;
  const scoped =
    request.role === 'sweep' ? [request.binding.scopeId]
    : request.role === 'bind' || request.role === 'reconcile' ? [request.scopeId]
    : [request.scopeId, ...(request.binding ? [request.binding.scopeId] : [])];
  if (scoped.some((scope) => scope !== target.scopeId)) {
    return `a ${request.role} call names another scope than the target`;
  }
  return null;
}

/** The host of a typed address, or null for a value that is no URL. */
function hostTyped(value: string): string | null {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

/** The connection-level roles, which serve no scope and change nothing in the vertical. */
function isConnectionLevel(
  request: ConnectorCallRequest,
): request is Extract<ConnectorCallRequest, { role: ConnectionLevelConnectorRole }> {
  return isConnectionLevelConnectorRole(request.role);
}
