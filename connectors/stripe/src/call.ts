import { connectorCallFailureOf, connectorScriptCallRequest, type ConnectorCallResponse, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import type { StripeScopeDoor, StripeState } from './connection.js';
import { probeStripeConnection, probeStripeSecret, reconcileStripeRecord, stripeCallState, type StripeCallOptions } from './index.js';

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
 * one scope. A reconcile without them is refused.
 *
 * **Or the ledger travels in the call** (D-73's state half, #3377): handed no live ledger, a reconcile
 * reads the rows the call carries ({@link stripeCallState}: its checkout row and its scope's binding),
 * and its write of the row is answered as a compare-and-swap over what it was carried (the answer's
 * `swaps`), which the platform applies only while the row still holds it. A swap that lost in process
 * was already dropped, because whoever moved the row read at least what this call did; one that loses at
 * the platform is dropped the same way. What a carried call cannot do is re-read the row after it asked
 * Stripe, so it decides against the row as the call was carried. A landing a newer one has already
 * passed reaches the vertical as an older status, which it keeps behind the newer (the payment-source
 * contract: a status only moves forward), and its swap loses. The binding is different: a scope unbound
 * while Stripe was read must not still receive the payment through the operation it named. So in
 * process, handed the live ledger to read it by (`live`), the door a carried reconcile lands through
 * re-reads the scope's binding just before the landing and refuses one that is no longer the binding
 * the call was carried: nothing lands, no swap is answered, and the next pass reads it again.
 *
 * Neither `sweep` nor `sweep-connection` fits: the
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
 * beside its message: the status, who refused (#841) and the taxonomy code and permission key of a
 * refusal that was the platform's (contracts' `connectorCallFailureOf`, read by the drain's own rules),
 * as WooCommerce's and Bolagsverket's do. The platform rebuilds such an answer as the error it reads
 * (`ConnectorCallFailed`), with the status and attribution the thrown error had. Only a `reconcile`
 * still has its throw handed back in process (`rethrow`): its caller is the sweep's pass door, which
 * reads the throw.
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
  /** The ledger, live. Absent, the call's own `state` is the ledger and its writes are answered as `swaps`. */
  state?: StripeState;
  scope(): Promise<StripeScopeDoor>;
  /**
   * With the ledger carried, in process: the live ledger, read for one row alone, the scope's binding,
   * re-read just before the landing, which is refused if it is no longer the binding the call carried.
   */
  live?: Pick<StripeState, 'get'>;
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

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

  // A reconcile's ledger: the live one handed beside the call, or the call's own, whose writes are answered.
  const carried = req.role === 'reconcile' && deps.landing && !deps.landing.state ? carriedLedger(req.state) : undefined;
  const landing =
    req.role === 'reconcile' && deps.landing && carried ? { ...deps.landing, state: carried.state, scope: landingHeldToBinding(req, deps.landing) } : deps.landing;
  try {
    const result = await runRole(req, options, { ...deps, ...(landing ? { landing } : {}) });
    // A probe or a bind writes no state, and a reconcile writes the ledger through the live state it was
    // handed or answers its swaps; every provider call went through the platform's recorded `fetch`.
    // Built, not written as a literal: the oldest contracts this compiles against name no `swaps`.
    const answer = { ok: true as const, result, state: [], uses: [], ...(carried ? { swaps: carried.swaps() } : {}) };
    return answer;
  } catch (e) {
    if (deps.rethrow && req.role === 'reconcile') throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: StripeCallOptions, deps: StripeCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeStripeSecret(req.secret, { ...options, fetch: deps.fetch, timeoutMs: STRIPE_PROBE_TIMEOUT_MS });
  if (req.role === 'probe') return probeStripeConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
  if (req.role === 'reconcile') {
    if (!deps.landing) throw new ConnectorRefusal('reconcile is not served by the Stripe connector without its ledger and the scope’s door');
    const { secret, ...connection } = req.connection;
    const { state, scope } = deps.landing;
    if (!state) throw new ConnectorRefusal('reconcile is not served by the Stripe connector without its ledger');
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
 * The ledger as a call carries it (`state`), read as a live one is. Its rows are written by compare and
 * swap alone: each swap is checked against what this call holds now and, when it holds, kept to be
 * answered over the row as the call carried it (`expected`, `null` for none). A put is refused: no
 * reconcile makes one, and a call that holds no lease has no other way to write.
 */
/**
 * A carried reconcile's door into its scope, held to the binding the call carried: with the live ledger
 * handed beside the call, the binding is re-read just before the landing and a changed one (unbound, or
 * bound again to another operation, while Stripe was read) is refused. Handed none, the door as it was.
 */
function landingHeldToBinding(
  req: { record: string; scopeId: string; state: readonly { key: string; value: unknown }[] },
  landing: StripeCallLanding,
): () => Promise<StripeScopeDoor> {
  const { live, scope } = landing;
  if (!live) return scope;
  const [, bindingKey] = stripeCallState({ role: 'reconcile', record: req.record, scopeId: req.scopeId }).keys;
  const carried = JSON.stringify(req.state.find((r) => r.key === bindingKey)?.value ?? null);
  return async () => {
    const door = await scope();
    return {
      invoke: async (operation, input) => {
        if (JSON.stringify((await live.get(bindingKey!)) ?? null) !== carried) {
          throw new Error(`scope ${req.scopeId}'s binding changed while checkout ${req.record} was read from Stripe; nothing lands, and the next pass reads it again`);
        }
        return door.invoke(operation, input);
      },
    };
  };
}

function carriedLedger(rows: readonly { key: string; value: unknown }[]): {
  state: StripeState;
  swaps(): { key: string; expected: unknown; value: unknown }[];
} {
  const carried = new Map(rows.map((r) => [r.key, r.value]));
  const current = new Map(carried);
  const swapped = new Map<string, unknown>();
  const json = (value: unknown): string => JSON.stringify(value ?? null);
  return {
    state: {
      get: async (key) => current.get(key),
      put: async (key) => {
        throw new Error(`a carried Stripe reconcile writes by compare and swap alone, and was asked to put '${key}'`);
      },
      list: async (prefix = '') =>
        [...current]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => ({ key, value })),
      swap: async (key, expected, value) => {
        const held = current.get(key);
        if (held === undefined ? expected !== undefined && expected !== null : json(held) !== json(expected)) return false;
        swapped.set(key, value ?? null);
        if (value === null || value === undefined) current.delete(key);
        else current.set(key, value);
        return true;
      },
    },
    swaps: () => [...swapped].map(([key, value]) => ({ key, expected: carried.get(key) ?? null, value })),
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
export function stripeReturnCalls(
  options: StripeCallOptions,
  how: {
    /** Each call carries its checkout row and its scope's binding, and answers its write as a swap ({@link stripeCallState}). */
    carried?: true;
    /** With `carried`: the live ledger, by which each landing re-reads its scope's binding just before it lands. */
    live?: Pick<StripeState, 'get'>;
  } = {},
): {
  config(): Record<string, string>;
  carriedState?: typeof stripeCallState;
  serve(request: unknown, io: { fetch: FetchLike; state?: StripeState; scope(): Promise<StripeScopeDoor>; rethrow?: boolean }): Promise<ConnectorCallResponse>;
} {
  return {
    config: (): Record<string, string> => (options.apiBase ? { apiBase: options.apiBase } : {}),
    ...(how.carried ? { carriedState: stripeCallState } : {}),
    serve: (request, io) =>
      runStripeCall(request, {
        fetch: io.fetch,
        // Handed none, the platform carried the rows in the call and applies the swaps answered.
        landing: { ...(io.state ? { state: io.state } : {}), scope: io.scope, ...(how.live ? { live: how.live } : {}) },
        options,
        ...(io.rethrow ? { rethrow: true } : {}),
      }),
  };
}
