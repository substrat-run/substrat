import {
  connectionCheckoutRequest,
  connectionId,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  instant,
  scopeId,
  tenantId,
  z,
  type ConnectionCheckoutResult,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import type { StripeConnection, StripeScopeDoor, StripeState } from './connection.js';
import { createStripeCheckout, probeStripeConnection, probeStripeSecret, reconcileStripeRecord, type StripeCallOptions } from './index.js';

/**
 * Stripe over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), shaped as Shopify's `runShopifyCall`.
 *
 * The control plane calls {@link runStripeCall} in its own process for the roles the contract has and
 * Stripe serves: `probe-candidate` (the connect-time check), `probe` (the stored connection's,
 * opened by the account it is keyed on), `bind` and `reconcile` (the sweep's re-read of one
 * checkout). Nothing else of the platform is handed in: no `ScopeHost`, no `HostAdmin`, no tenant
 * to choose.
 *
 * A `bind` is where the connector says what a binding of it may carry. A Stripe binding names the
 * scope, the operation each outcome lands through and the key it checks, which the platform holds,
 * and nothing of Stripe's: there is no account, folder or window to choose, since a checkout names
 * its own scope and the connection is the account. So a bind admits no options and answers none,
 * calls nothing and writes nothing. The platform refuses a binding whose connection does not hold
 * the key before it is called, and keeps the binding at `stripe:binding:<scopeId>` once it answered
 * (`keyedInspection`'s `bind` in `@substrat-run/control-plane-api`), in the shape the checkout, the
 * webhook and the sweep read back.
 *
 * The sweep (#3377) is the contract's `reconcile` role, one call per checkout row it reads, as
 * Scrive's return path is: the row's checkout is the call's `record`, and the scope the row names is
 * the call's one scope. The platform makes each call over the connection the pass opened, on the
 * account the rows name (`firstPartyPassReturnDoor` in `@substrat-run/control-plane-api`), and hands
 * beside it what no hop carries: the ledger, live, since a landing is decided against the row re-read
 * just before it and written back by compare and swap only over what was read, and a door into that
 * one scope. A reconcile without them is refused. Neither `sweep` nor `sweep-connection` fits: the
 * first carries one binding where the pass walks the connection's whole ledger, with one cursor and
 * one webhook across every scope, and the second lands its answer after the call, where Stripe's
 * landing is decided and swapped inside it. What decides WHICH rows (the pass's cursor and cap), the
 * webhook registration and the pruning of settled rows stay the pass's own (`sweepStripe`).
 *
 * The checkout (#3377) is the contract's `checkout` role, a first-party call made inside the
 * vertical's request: the call carries the credential, the scope the payment lands in and what the
 * vertical asked for, and answers `connectionCheckoutResult`. Like a `reconcile`, it is served in the
 * control plane's process with the ledger, live, and a door into that one scope handed beside it
 * (`checkout`), and refused without them: a reference is claimed and its session published by compare
 * and swap as the call runs, and reopening a reference may land the outcome of the session it replaces.
 * Contracts added the role after this connector's peer floor, so it is read with this connector's own
 * schema before the contract's parser, which at the floor does not know it.
 *
 * The webhook is no role of the contract, and is handed one connection's door instead
 * (`StripeReturnDoor`): it reads the connection's own ledger (the checkouts it opened), lands each
 * outcome in the scope its row names, through that scope's binding, and writes the ledger by compare
 * and swap as it runs. So it runs in the control plane's process, against the live state.
 *
 * A probe, a bind or a reconcile that fails answers `ok: false` with what the drain decides from
 * beside its message: the status, who refused (#841) and the taxonomy code and permission key of a
 * refusal that was the platform's (contracts' `connectorCallFailureOf`, read by the drain's own rules),
 * as WooCommerce's and Bolagsverket's do. The platform rebuilds such an answer as the error it reads
 * (`ConnectorCallFailed`), with the status and attribution the thrown error had. A `reconcile` and a
 * `checkout` still have their throw handed back in process (`rethrow`): the sweep's pass door reads the
 * first, and the checkout relay answers the vertical from the second (`StripeCheckoutRefusal`'s status).
 */

/** The bound on a stored connection's probe, and on a candidate's: a person is waiting on a form. */
export const STRIPE_PROBE_TIMEOUT_MS = 15_000;
/** The bound on each provider call of a checkout, which a buyer is waiting on. */
export const STRIPE_CHECKOUT_TIMEOUT_MS = 20_000;
/** The bound on each provider call of a webhook, which Stripe delivers again on a failure. */
export const STRIPE_CALLBACK_TIMEOUT_MS = 20_000;
/** The bound on each provider call of a sweep. */
export const STRIPE_SWEEP_TIMEOUT_MS = 30_000;

export interface StripeCallDeps {
  /** The fetch Stripe is called through; for a stored connection, the platform records each call made through it. */
  fetch: FetchLike;
  /** The configuration for a call that carries none. */
  options?: StripeCallOptions;
  /**
   * In process only: a `reconcile` or a `checkout` throws what the connector threw instead of answering
   * `ok: false`. Every other role answers its failure with the facts the drain reads, whatever this says.
   */
  rethrow?: boolean;
  /**
   * In process only: what a `reconcile` is served with, and without which it is refused: this
   * connection's ledger, live, and a door into the one scope the call names.
   */
  landing?: StripeCallLanding;
  /**
   * In process only: what a `checkout` is served with, and without which it is refused: this
   * connection's ledger, live, and a door into the one scope the call names. The same doors as a
   * `reconcile`'s, and handed separately, so a caller serving one role is not serving the other.
   */
  checkout?: StripeCallLanding;
}

/** The doors a `reconcile` is handed beside the call, in process: see {@link StripeCallDeps.landing}. */
export interface StripeCallLanding {
  state: StripeState;
  scope(): Promise<StripeScopeDoor>;
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * The options a call's configuration names: the API base, for a deployment pointed at a stub, and the
 * control plane's public origin a checkout registers the webhook endpoint under (absent, poll-only).
 */
export function stripeCallOptionsOf(config: Record<string, string> | undefined): StripeCallOptions {
  const { apiBase, callbackBase, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Stripe configuration: ${unknown.join(', ')}`);
  return { ...(apiBase ? { apiBase } : {}), ...(callbackBase ? { callbackBase } : {}) };
}

/**
 * The contract's `checkout` call (`connectorCheckoutCall` in contracts), as this connector reads it.
 * Its own copy because the role is newer than this connector's peer floor, whose parser refuses it;
 * built from schemas the floor has, and as strict as the contract's.
 */
const stripeCheckoutCall = z
  .object({
    role: z.literal('checkout'),
    provider: z.literal('stripe'),
    connection: z
      .object({
        id: connectionId,
        tenantId,
        vertical: z.string().min(1),
        provider: z.literal('stripe'),
        externalAccountRef: z.string().nullable(),
        expiresAt: instant.nullable(),
        secret: z.record(z.string(), z.string()),
      })
      .strict(),
    scopeId,
    checkout: connectionCheckoutRequest.omit({ tenantId: true, scopeId: true, provider: true }),
    state: z.array(z.unknown()),
    config: z.record(z.string(), z.string()).optional(),
  })
  .strict();
type StripeCheckoutCall = z.infer<typeof stripeCheckoutCall>;

const isCheckoutCall = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'checkout';

const notACall = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): Error => {
  const issue = error.issues[0];
  // Where, never the values: a call carries a credential.
  return new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
};

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve) throws, and the caller reports it as its own failure. A call that ran
 * answers the contract's response: a probe's verdict is its `result`.
 */
export async function runStripeCall(body: unknown, deps: StripeCallDeps): Promise<ConnectorCallResponse> {
  if (isCheckoutCall(body)) return runCheckoutCall(body, deps);
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const req = parsed.data;
  if (req.provider !== 'stripe') throw new Error(`this connector serves stripe, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', 'bind', ...(deps.landing ? ['reconcile'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...stripeCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    const result = await runRole(req, options, deps);
    // A probe or a bind writes no state, and a reconcile writes the ledger through the live state it was
    // handed; every provider call went through the platform's recorded `fetch`.
    return { ok: true, result, state: [], uses: [] };
  } catch (e) {
    if (deps.rethrow && req.role === 'reconcile') throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/** A `checkout` call: read with this connector's own schema, then served with the live doors it was handed. */
async function runCheckoutCall(body: unknown, deps: StripeCallDeps): Promise<ConnectorCallResponse> {
  const parsed = stripeCheckoutCall.safeParse(body);
  if (!parsed.success) {
    // Another provider's checkout is the same error as another provider's probe.
    const provider = (body as { provider?: unknown }).provider;
    if (typeof provider === 'string' && provider !== 'stripe') throw new Error(`this connector serves stripe, not ${provider}`);
    throw notACall(parsed.error);
  }
  const req = parsed.data;
  if (!deps.checkout) throw new Error('checkout is not served by this connector without its ledger and the scope’s door');
  const options = req.config !== undefined ? { ...deps.options, ...stripeCallOptionsOf(req.config) } : (deps.options ?? {});
  try {
    const result = await checkoutOver(req, deps.checkout, deps.fetch, options);
    // The ledger is written through the live state the call was handed; every provider call went
    // through the platform's recorded `fetch`.
    return { ok: true, result, state: [], uses: [] };
  } catch (e) {
    if (deps.rethrow) throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/** Open the checkout over the connection the call carries, reaching the one scope it names and no other. */
function checkoutOver(req: StripeCheckoutCall, doors: StripeCallLanding, fetch: FetchLike, options: StripeCallOptions): Promise<ConnectionCheckoutResult> {
  const { secret, ...connection } = req.connection;
  const conn: StripeConnection = {
    connection,
    secret,
    fetch,
    state: doors.state,
    scope: (id) => (id === req.scopeId ? doors.scope() : Promise.reject(new ConnectorRefusal(`this checkout reaches scope ${req.scopeId} alone`))),
  };
  return createStripeCheckout({ connectionId: connection.id, state: doors.state, open: async () => conn }, req.scopeId, req.checkout, options);
}

async function runRole(req: ConnectorScriptCallRequest, options: StripeCallOptions, deps: StripeCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeStripeSecret(req.secret, { ...options, fetch: deps.fetch, timeoutMs: STRIPE_PROBE_TIMEOUT_MS });
  if (req.role === 'probe') return probeStripeConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
  if (req.role === 'reconcile') {
    if (!deps.landing) throw new ConnectorRefusal('reconcile is not served by the Stripe connector without its ledger and the scope’s door');
    const { secret, ...connection } = req.connection;
    const { state, scope } = deps.landing;
    return reconcileStripeRecord({ connection, secret, fetch: deps.fetch, state, scopeId: req.scopeId, scope }, req.record, options);
  }
  if (req.role === 'bind') {
    // The names only, never the values: an option is the declaring app's, and is refused, not echoed.
    const given = Object.keys(req.options);
    if (given.length > 0) throw new ConnectorRefusal(`a Stripe binding takes no options; it was given ${given.join(', ')}`);
    return { options: {} };
  }
  throw new ConnectorRefusal(`${req.role} is not served by the Stripe connector`);
}

/**
 * What the platform's checkout door (`firstPartyCheckout` in `@substrat-run/control-plane-api`) makes
 * a checkout call through, in process (#3377): the configuration the call carries (the API base, and
 * the origin the webhook endpoint is registered under), and the call served by {@link runStripeCall}
 * with the ledger and the call's one scope's door handed beside it. `options` are what no call
 * carries (a test's clock). What the connector threw reaches the caller as thrown.
 */
export function stripeCheckoutCalls(options: StripeCallOptions): {
  config(): Record<string, string>;
  serve(request: unknown, io: { fetch: FetchLike; state: StripeState; scope(): Promise<StripeScopeDoor> }): Promise<ConnectorCallResponse>;
} {
  const { apiBase, callbackBase, ...rest } = options;
  return {
    config: (): Record<string, string> => ({ ...(apiBase ? { apiBase } : {}), ...(callbackBase ? { callbackBase } : {}) }),
    serve: (request, io) => runStripeCall(request, { fetch: io.fetch, checkout: { state: io.state, scope: io.scope }, options: rest, rethrow: true }),
  };
}

/**
 * What the platform's pass door (`firstPartyPassReturnDoor` in `@substrat-run/control-plane-api`) makes
 * the sweep's `reconcile` calls through, in process (#3377): the configuration each call carries (the
 * API base, for a deployment pointed at a stub), and the call served by {@link runStripeCall} with the
 * ledger and the call's one scope's door handed beside it. `options` are one pass's
 * ({@link stripeSweepPass}), so the pass's calls share what it remembers. A call the connector does
 * not admit throws.
 */
export function stripeReturnCalls(options: StripeCallOptions): {
  config(): Record<string, string>;
  serve(request: unknown, io: { fetch: FetchLike; state: StripeState; scope(): Promise<StripeScopeDoor>; rethrow?: boolean }): Promise<ConnectorCallResponse>;
} {
  return {
    config: (): Record<string, string> => (options.apiBase ? { apiBase: options.apiBase } : {}),
    serve: (request, io) =>
      runStripeCall(request, { fetch: io.fetch, landing: { state: io.state, scope: io.scope }, options, ...(io.rethrow ? { rethrow: true } : {}) }),
  };
}
