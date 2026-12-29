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
import { maskKeys } from './api.js';
import type { StripeConnection, StripeScopeDoor, StripeState } from './connection.js';
import { StripeCheckoutRefusal, StripeKeyRefusal, createStripeCheckout, prepareStripeCandidate, probeStripeConnection, probeStripeSecret, reconcileStripeRecord, stripeCallState, type StripeCallOptions } from './index.js';

/**
 * Stripe over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), shaped as Shopify's `runShopifyCall`.
 *
 * The control plane calls {@link runStripeCall} in its own process for the roles the contract has and
 * Stripe serves: `prepare` (contracts' `connectorPrepareCall`: a key pinned to its account before it is
 * stored, {@link prepareStripeCandidate}; its refusal is the call's `result`), `probe-candidate` (the connect-time check), `probe` (the stored connection's,
 * opened by the account it is keyed on), `bind` and `reconcile` (the sweep's re-read of one
 * checkout). Nothing else of the platform is handed in: no `ScopeHost`, no `HostAdmin`, no tenant
 * to choose.
 *
 * A `prepare` judges a replacement against the account the connection is pinned to, so that is all of the
 * stored credential it admits: a call carrying anything more of it, the stored key above all, is refused.
 * It makes one read of Stripe, the account the new key names.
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
 * (`ConnectorCallFailed`), with the status and attribution the thrown error had. A `reconcile` answers
 * its failure the same way, and the two outcomes the sweep reports by name (a checkout Stripe no longer
 * has, a row written under another account) as its result, so the pass reads them off the answer rather
 * than off an error's class, which no hop carries. A `checkout` does the same: a refusal the app is shown
 * ({@link StripeCheckoutRefusal}'s status and words) is its result, a {@link StripeCheckoutRefused}, and a
 * Stripe failure the checkout relay only logs is `ok: false`. The platform's end of the call
 * ({@link stripeCheckoutCalls}) rebuilds the refusal, so the relay tells the two apart as it always did.
 * An answered error never carries a Stripe key: its words are masked as the sweep's report is, and Stripe's
 * own words in a refusal where they are read (`StripeApiError`).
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
   * In process only: what a `reconcile` is served with, and without which it is refused: this
   * connection's ledger, live, and a door into the one scope the call names.
   */
  landing?: StripeCallLanding;
  /**
   * In process only: what a `checkout` is served with, and without which it is refused: this
   * connection's ledger, live, and a door into the one scope the call names. Handed separately from a
   * `reconcile`'s, so a caller serving one role is not serving the other, and never carried: a checkout
   * claims its reference and publishes its session against the live ledger as it runs.
   */
  checkout?: StripeCallCheckout;
}

/** The doors a `checkout` is handed beside the call, in process: see {@link StripeCallDeps.checkout}. */
export interface StripeCallCheckout {
  /** The ledger, live. */
  state: StripeState;
  scope(): Promise<StripeScopeDoor>;
}

/** The doors a `reconcile` is handed beside the call, in process: see {@link StripeCallDeps.landing}. */
export interface StripeCallLanding {
  /** The ledger, live. Absent, the call's own `state` is the ledger and its writes are answered as `swaps`. */
  state?: StripeState;
  /**
   * The call's one scope. Absent (the ledger carried, too), the call lands nothing itself: it answers
   * the landing (`land`) with the rows it decided it against (`holds`), and the platform lands it in
   * that scope once those rows still hold, then applies the swaps (#3377).
   */
  scope?(): Promise<StripeScopeDoor>;
  /**
   * With the ledger carried, in process: the live ledger, read for one row alone, the scope's binding,
   * re-read just before the landing, which is refused if it is no longer the binding the call carried.
   */
  live?: Pick<StripeState, 'get'>;
}

const ERROR_MAX = 600;
/** An answered error's words: masked before they are cut, so no key, nor the start of one, is answered. */
const message = (e: unknown): string => maskKeys(e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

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

/**
 * The contract's `prepare` call (`connectorPrepareCall` in contracts), as this connector reads it. Its
 * own copy because the role is newer than this connector's peer floor; stricter than the contract's in
 * `previous`, which holds the stored credential's account and no more.
 */
const prepareCall = z
  .object({
    role: z.literal('prepare'),
    provider: z.literal('stripe'),
    candidate: z.record(z.string(), z.string()),
    previous: z.object({ account: z.string().optional() }).strict().optional(),
    config: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const isCheckoutCall = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'checkout';

const notACall = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): Error => {
  const issue = error.issues[0];
  // Where, never the values: a call carries a credential.
  return new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
};

/** A `prepare` call: the credential to store, or why it will not be, as the call's result. */
async function runPrepare(body: object, deps: StripeCallDeps): Promise<ConnectorCallResponse> {
  const { provider } = body as { provider?: unknown };
  if (typeof provider === 'string' && provider !== 'stripe') throw new Error(`this connector serves stripe, not ${provider}`);
  const parsed = prepareCall.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const { candidate, previous, config } = parsed.data;
  const options = { ...deps.options, ...stripeCallOptionsOf(config), fetch: deps.fetch };
  try {
    return { ok: true, result: await prepareStripeCandidate(options)(candidate, previous), state: [], uses: [] };
  } catch (e) {
    if (e instanceof StripeKeyRefusal) return { ok: true, result: { refusal: { status: e.status, error: message(e) } }, state: [], uses: [] };
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve) throws, and the caller reports it as its own failure. A call that ran
 * answers the contract's response: a probe's verdict is its `result`.
 */
export async function runStripeCall(body: unknown, deps: StripeCallDeps): Promise<ConnectorCallResponse> {
  if (typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'prepare') return runPrepare(body, deps);
  if (isCheckoutCall(body)) return runCheckoutCall(body, deps);
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const req = parsed.data;
  if (req.provider !== 'stripe') throw new Error(`this connector serves stripe, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', 'bind', ...(deps.landing ? ['reconcile'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...stripeCallOptionsOf(req.config) } : (deps.options ?? {});

  // A reconcile's ledger: the live one handed beside the call, or the call's own, whose writes are answered.
  const carried = req.role === 'reconcile' && deps.landing && !deps.landing.state ? carriedLedger(req.state) : undefined;
  // Handed no door into its scope either, the call answers what it lands.
  const answered = req.role === 'reconcile' && carried && !deps.landing?.scope ? recordedLandings() : undefined;
  const landing =
    req.role === 'reconcile' && deps.landing && carried
      ? { ...deps.landing, state: carried.state, scope: answered ? answered.scope : landingHeldToBinding(req, deps.landing) }
      : deps.landing;
  try {
    const result = await runRole(req, options, { ...deps, ...(landing ? { landing } : {}) });
    // A probe or a bind writes no state, and a reconcile writes the ledger through the live state it was
    // handed or answers its swaps, and lands through the door it was handed or answers its landings;
    // every provider call went through the platform's recorded `fetch`.
    // Built, not written as a literal: the oldest contracts this compiles against name no `swaps`, `land` or `holds`.
    const land = answered?.land() ?? [];
    const answer = {
      ok: true as const,
      result,
      state: [],
      uses: [],
      ...(carried ? { swaps: carried.swaps() } : {}),
      // What it lands was decided against the rows it was carried: the checkout as it stood, and the
      // scope's binding. The platform lands nothing once either moved, and the next pass reads it again.
      ...(land.length > 0 ? { land, holds: heldBy(req) } : {}),
    };
    return answer;
  } catch (e) {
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
    // The app's to be told, so it is what the call found out rather than a call that failed (#3377).
    if (e instanceof StripeCheckoutRefusal) {
      return { ok: true, result: { refusal: { status: e.status, error: e.message } } satisfies StripeCheckoutRefused, state: [], uses: [] };
    }
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/**
 * What a `checkout` call answers when the ask is refused (#3377), in place of `connectionCheckoutResult`:
 * the status the relay answers the app with, and the words it is shown.
 */
const stripeCheckoutRefused = z
  .object({ refusal: z.object({ status: z.union([z.literal(400), z.literal(409), z.literal(503)]), error: z.string().min(1) }).strict() })
  .strict();
export type StripeCheckoutRefused = z.infer<typeof stripeCheckoutRefused>;

/** Open the checkout over the connection the call carries, reaching the one scope it names and no other. */
function checkoutOver(req: StripeCheckoutCall, doors: StripeCallCheckout, fetch: FetchLike, options: StripeCallOptions): Promise<ConnectionCheckoutResult> {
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
    if (!state) throw new ConnectorRefusal('reconcile is not served by the Stripe connector without its ledger');
    if (!scope) throw new ConnectorRefusal('reconcile is not served by the Stripe connector with its ledger live and no door into the scope');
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
 * A carried reconcile's door into its scope, held to the binding the call carried: with the live ledger
 * handed beside the call, the binding is re-read just before the landing and a changed one (unbound, or
 * bound again to another operation, while Stripe was read) is refused. Handed none, the door as it was.
 */
function landingHeldToBinding(
  req: { record: string; scopeId: string; state: readonly { key: string; value: unknown }[] },
  landing: StripeCallLanding,
): (() => Promise<StripeScopeDoor>) | undefined {
  const { live, scope } = landing;
  if (!live || !scope) return scope;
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

/** Every row a reconcile was carried, as it was carried: `null` for one it found absent. */
function heldBy(req: ConnectorScriptCallRequest): { key: string; expected: unknown }[] {
  if (req.role !== 'reconcile') return [];
  return stripeCallState({ role: 'reconcile', record: req.record, scopeId: req.scopeId }).keys.map((key) => ({
    key,
    expected: req.state.find((r) => r.key === key)?.value ?? null,
  }));
}

/**
 * A carried reconcile's door into its scope when it is handed none: what it lands is recorded, in order,
 * to be answered (`land`) for the platform to land as the connection. The landing's own answer is not
 * read by the reconcile, so nothing is lost by its not being there yet.
 */
function recordedLandings(): { scope(): Promise<StripeScopeDoor>; land(): { operation: string; input: unknown }[] } {
  const landed: { operation: string; input: unknown }[] = [];
  const door: StripeScopeDoor = {
    invoke: async (operation, input) => {
      landed.push({ operation, input });
      return undefined;
    },
  };
  return { scope: async () => door, land: () => [...landed] };
}

/**
 * The ledger as a call carries it (`state`), read as a live one is. Its rows are written by compare and
 * swap alone: each swap is checked against what this call holds now and, when it holds, kept to be
 * answered over the row as the call carried it (`expected`, `null` for none). A put is refused: no
 * reconcile makes one, and a call that holds no lease has no other way to write.
 */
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
 * What the platform's checkout door (`firstPartyCheckout` in `@substrat-run/control-plane-api`) makes
 * a checkout call through, in process (#3377): the configuration the call carries (the API base, and
 * the origin the webhook endpoint is registered under), and the call served by {@link runStripeCall}
 * with the ledger and the call's one scope's door handed beside it. `options` are what no call
 * carries (a test's clock). An answered refusal is thrown here as the {@link StripeCheckoutRefusal} the
 * relay answers the app from; a call that failed is returned as it answered.
 */
export function stripeCheckoutCalls(options: StripeCallOptions): {
  config(): Record<string, string>;
  serve(request: unknown, io: { fetch: FetchLike; state: StripeState; scope(): Promise<StripeScopeDoor> }): Promise<ConnectorCallResponse>;
} {
  const { apiBase, callbackBase, ...rest } = options;
  return {
    config: (): Record<string, string> => ({ ...(apiBase ? { apiBase } : {}), ...(callbackBase ? { callbackBase } : {}) }),
    serve: async (request, io) => {
      const answer = await runStripeCall(request, { fetch: io.fetch, checkout: { state: io.state, scope: io.scope }, options: rest });
      const refused = answer.ok ? stripeCheckoutRefused.safeParse(answer.result) : undefined;
      if (refused?.success) throw new StripeCheckoutRefusal(refused.data.refusal.error, refused.data.refusal.status);
      return answer;
    },
  };
}

/**
 * What the platform's pass door (`firstPartyPassReturnDoor` in `@substrat-run/control-plane-api`) makes
 * the sweep's `reconcile` calls through, in process (#3377): the configuration each call carries (the
 * API base, for a deployment pointed at a stub), and the call served by {@link runStripeCall} with the
 * ledger and the call's one scope's door handed beside it. `options` are one pass's
 * ({@link stripeSweepPass}), so the pass's calls share what it remembers. A call the connector does
 * not admit throws; one that failed answers so, and the pass door rebuilds it as `ConnectorCallFailed`.
 */
export function stripeReturnCalls(
  options: StripeCallOptions,
  how: {
    /** Each call carries its checkout row and its scope's binding, and answers its write as a swap ({@link stripeCallState}). */
    carried?: true;
    /** With `carried`: the live ledger, by which each landing re-reads its scope's binding just before it lands. */
    live?: Pick<StripeState, 'get'>;
    /**
     * With `carried`: each call is made through `serveAnswered`, handed no door into its scope, and
     * answers what it lands, with the rows it holds, which the platform lands as the connection before
     * applying its swaps (#3377). The platform checks the rows held, so `live` is not read there.
     */
    answered?: true;
  } = {},
): {
  config(): Record<string, string>;
  carriedState?: typeof stripeCallState;
  /** `rethrow` is read by no `reconcile`, which answers its failure (#3377); accepted so a caller that still sends it is served. */
  serve(request: unknown, io: { fetch: FetchLike; state?: StripeState; scope(): Promise<StripeScopeDoor>; rethrow?: boolean }): Promise<ConnectorCallResponse>;
  /** With `answered`: each call is made through this, handed the egress alone, and answers what it lands. */
  serveAnswered?(request: unknown, io: { fetch: FetchLike; rethrow?: boolean }): Promise<ConnectorCallResponse>;
} {
  if (how.answered && !how.carried) throw new Error('a Stripe reconcile answers what it lands only when its rows are carried');
  return {
    config: (): Record<string, string> => (options.apiBase ? { apiBase: options.apiBase } : {}),
    ...(how.carried ? { carriedState: stripeCallState } : {}),
    serve: (request, io) =>
      runStripeCall(request, {
        fetch: io.fetch,
        // Handed none, the platform carried the rows in the call and applies the swaps answered.
        landing: { ...(io.state ? { state: io.state } : {}), scope: io.scope, ...(how.live ? { live: how.live } : {}) },
        options,
      }),
    // Handed no state and no scope: the platform carried the rows, and lands and swaps what the call answers.
    ...(how.answered
      ? {
          serveAnswered: (request: unknown, io: { fetch: FetchLike; rethrow?: boolean }) =>
            runStripeCall(request, { fetch: io.fetch, landing: {}, options }),
        }
      : {}),
  };
}
