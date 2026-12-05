import {
  connectorScriptCallRequest,
  errorCodeOf,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type ErrorCode,
  type PlatformRequestFailureOrigin,
} from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import type { StripeScopeDoor, StripeState } from './connection.js';
import { probeStripeConnection, probeStripeSecret, reconcileStripeRecord, type StripeCallOptions } from './index.js';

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
 * The rest of the payment round trip is no role of the contract, and is handed one connection's door
 * instead (`StripeConnectionDoor`, `StripeReturnDoor`):
 *
 * - **the checkout** opens a session inside the vertical's request and answers its page, which no
 *   role does;
 * - **the webhook** reads the connection's own ledger (the checkouts it opened) and lands each
 *   outcome in the scope its row names, through that scope's binding;
 * - both write that ledger by compare and swap as they run (a reference's claim, a checkout's landed
 *   status), which a hop's state snapshot cannot carry. So they run in the control plane's process,
 *   against the live state.
 *
 * A probe, a bind or a reconcile that fails answers `ok: false` with what the drain decides from
 * beside its message: the status, who refused (#841) and the taxonomy code of a refusal that was the
 * platform's ({@link stripeFailureOf}), as WooCommerce's and Bolagsverket's do. The platform rebuilds
 * such an answer as the error it reads (`ConnectorCallFailed`), with the status and attribution the
 * thrown error had. Only a `reconcile` still has its throw handed back in process (`rethrow`): its
 * caller is the sweep's pass door, which reads the throw.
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
   * In process only: a `reconcile` throws what the connector threw instead of answering `ok: false`.
   * Every other role answers its failure with the facts the drain reads, whatever this says.
   */
  rethrow?: boolean;
  /**
   * In process only: what a `reconcile` is served with, and without which it is refused: this
   * connection's ledger, live, and a door into the one scope the call names.
   */
  landing?: StripeCallLanding;
}

/** The doors a `reconcile` is handed beside the call, in process: see {@link StripeCallDeps.landing}. */
export interface StripeCallLanding {
  state: StripeState;
  scope(): Promise<StripeScopeDoor>;
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * What a failed call says beside its message (#3377): the status, who refused (#841), and the
 * taxonomy code of a refusal that was the platform's. The drain decides terminality and attribution
 * from exactly these, so a call answers them rather than throwing.
 *
 * Read by the rules the drain reads a throw by (control-plane-api's `attributeFailure`), so the
 * answer settles as the throw would have: a `ControlPlaneError` or a taxonomy code is the platform's
 * (a landing the scope refused), a bare status is the provider's (`StripeApiError`, whose own `code`
 * is Stripe's and no taxonomy code), anything else is `unknown`. Only an HTTP status is carried.
 *
 * Declared here rather than read off the contract's type, because the oldest contracts this
 * connector compiles against (`lint:peer-floor`) predates the fields; WooCommerce's is the same rule.
 */
export function stripeFailureOf(e: unknown): { status?: number; origin: PlatformRequestFailureOrigin; code?: ErrorCode } {
  const raw = (e as { status?: unknown } | null)?.status;
  const status = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  const http = status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {};
  const code = errorCodeOf(e);
  if (code !== undefined) return { ...http, origin: 'platform', code };
  if ((e as { name?: unknown } | null)?.name === 'ControlPlaneError') return { ...http, origin: 'platform' };
  if (status !== undefined) return { ...http, origin: 'provider' };
  return { origin: 'unknown' };
}

/** The options a call's configuration names: the API base, for a deployment pointed at a stub. */
export function stripeCallOptionsOf(config: Record<string, string> | undefined): StripeCallOptions {
  const { apiBase, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Stripe configuration: ${unknown.join(', ')}`);
  return apiBase ? { apiBase } : {};
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve) throws, and the caller reports it as its own failure. A call that ran
 * answers the contract's response: a probe's verdict is its `result`.
 */
export async function runStripeCall(body: unknown, deps: StripeCallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    throw new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
  }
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
    // Read structurally: the contracts at this package's peer floor carry no `reconcile` role.
    const role: string = req.role;
    if (deps.rethrow && role === 'reconcile') throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...stripeFailureOf(e) };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: StripeCallOptions, deps: StripeCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeStripeSecret(req.secret, { ...options, fetch: deps.fetch, timeoutMs: STRIPE_PROBE_TIMEOUT_MS });
  if (req.role === 'probe') return probeStripeConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
  // Read structurally: the contracts at this package's peer floor carry no `reconcile` role, so its
  // type cannot name one (`lint:peer-floor`), while the contracts the platform runs parsed it whole.
  const role: string = req.role;
  if (role === 'reconcile') {
    const call = req as unknown as StripeReconcileRequest;
    if (!deps.landing) throw new ConnectorRefusal('reconcile is not served by the Stripe connector without its ledger and the scope’s door');
    const { secret, ...connection } = call.connection;
    const { state, scope } = deps.landing;
    return reconcileStripeRecord({ connection, secret, fetch: deps.fetch, state, scopeId: call.scopeId, scope }, call.record, options);
  }
  if (req.role === 'bind') {
    // The names only, never the values: an option is the declaring app's, and is refused, not echoed.
    const given = Object.keys(req.options);
    if (given.length > 0) throw new ConnectorRefusal(`a Stripe binding takes no options; it was given ${given.join(', ')}`);
    return { options: {} };
  }
  throw new ConnectorRefusal(`${req.role} is not served by the Stripe connector`);
}

/** The connection a call carries, as every role at this package's peer floor names it. */
type CallConnection = Extract<ConnectorScriptCallRequest, { role: 'probe' }>['connection'];

/** The half of the contract's `reconcile` call Stripe reads. */
interface StripeReconcileRequest {
  connection: CallConnection;
  scopeId: string;
  record: string;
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
