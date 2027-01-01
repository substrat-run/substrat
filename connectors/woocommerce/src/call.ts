import {
  connectorCallFailureOf,
  connectorScriptCallRequest,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type ScopeId,
  z,
} from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type ConnectionContext, type FetchLike, type ScopedConnectionContext } from '@substrat-run/kernel';
import {
  WOOCOMMERCE_PROVIDER,
  WooCommerceKeyRefusal,
  dispatchWooCommerceRequest,
  prepareWooCommerceCandidate,
  probeWooCommerceConnection,
  probeWooCommerceSecret,
  sweepWooCommerceScope,
  type WooCommerceCallOptions,
} from './index.js';

/**
 * WooCommerce over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`, #3377).
 *
 * {@link runWooCommerceCall} is the connector's whole surface to the platform. The control plane calls
 * it in its own process, one opened connection per call: the credential (`secret`, or the opened
 * `connection.secret`), the deployment's configuration, and on a scoped call the platform's binding.
 * Nothing else of the platform is handed in: no `ScopeHost`, no `HostAdmin`, no tenant to choose.
 *
 * The roles served:
 *
 * - `prepare` (contracts' `connectorPrepareCall`): a key pinned to the store it reads, before it is
 *   checked and stored ({@link prepareWooCommerceCandidate}). A key it will not store is the call's
 *   `result`, a `refusal` with the status and the words for the person connecting. Its answer carries
 *   the key, so it is made in the control plane's process alone and is no script's role.
 * - `probe-candidate` and `probe`: the connect-time check and the stored connection's.
 * - `sweep`: one bound scope's poll ({@link sweepWooCommerceScope}). Its `result` is a
 *   `connectorSweepResult` (`landed`, `more`) with the scope's outcome beside it.
 * - `dispatch`: a write-back request ({@link dispatchWooCommerceRequest}).
 *
 * The scoped roles need two doors the caller hands in, which the contract does not carry over a hop
 * yet: the scope the call lands in (`scope`), and the connection's state for that scope (`state`,
 * the sweep's cursor and delivered ids). In process the control plane supplies both; without them a
 * scoped role is refused. `sweep-connection` (#3376) is not served: its answer is landed by the
 * platform after the call, and the walk decides whether to wait at a record or move past it from that
 * record's own landing (#3241), which an answer-then-land round cannot report back.
 *
 * A call that failed answers `ok: false` with what the drain decides from (#3377): the HTTP status,
 * who refused (#841) and the taxonomy code and permission key of a refusal that was the platform's
 * (contracts' `connectorCallFailureOf`, read by the drain's own rules). It is never thrown, so the
 * control plane calls it in process the way a hop would, and rebuilds a failed answer as the error the
 * drain reads.
 *
 * Every provider call goes through `fetch`, which the platform records as a use of the connection as
 * it is made, so the answer reports none again. The credential summary, the activity and the binding
 * health are plain functions of what the platform holds, and need no call.
 */

/** A door into the one scope a scoped call is for, opened as the connection. */
export type WooCommerceScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

export interface WooCommerceCallDeps {
  /** The fetch the store is called through; the platform records each call made through it. */
  fetch: FetchLike;
  /**
   * The configuration for a call that carries none: the control plane sends no `config` on this
   * connector's sweep or dispatch.
   */
  options?: WooCommerceCallOptions;
  /** The scope a scoped call lands in. Absent, a scoped role is refused. */
  scope?: WooCommerceScopeDoor;
  /** The connection's state for the scope a `sweep` is for. Absent, a sweep is refused. */
  state?: ConnectionContext['state'];
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * The options a call's configuration names. WooCommerce has none: the store is the credential's,
 * so an unknown key is refused rather than ignored.
 */
export function woocommerceCallOptionsOf(config: Record<string, string> | undefined): WooCommerceCallOptions {
  const unknown = Object.keys(config ?? {});
  if (unknown.length > 0) throw new Error(`unknown WooCommerce configuration: ${unknown.join(', ')}`);
  return {};
}

/**
 * The contract's `prepare` call (`connectorPrepareCall` in contracts), as this connector reads it. Its
 * own copy because the role is newer than this connector's peer floor; as strict as the contract's.
 */
const prepareCall = z
  .object({
    role: z.literal('prepare'),
    provider: z.literal('woocommerce'),
    candidate: z.record(z.string(), z.string()),
    previous: z.record(z.string(), z.string()).optional(),
    config: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const notACall = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): Error => {
  const issue = error.issues[0];
  // Where, never the values: a call carries a credential.
  return new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
};

/** A `prepare` call: the key to store, or why it will not be, as the call's result. */
async function runPrepare(body: object, deps: WooCommerceCallDeps): Promise<ConnectorCallResponse> {
  const { provider } = body as { provider?: unknown };
  if (typeof provider === 'string' && provider !== WOOCOMMERCE_PROVIDER) throw new Error(`this connector serves ${WOOCOMMERCE_PROVIDER}, not ${provider}`);
  const parsed = prepareCall.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const { candidate, previous, config } = parsed.data;
  const options = { ...deps.options, ...woocommerceCallOptionsOf(config) };
  try {
    return { ok: true, result: await prepareWooCommerceCandidate({ ...options, fetch: deps.fetch })(candidate, previous), state: [], uses: [] };
  } catch (e) {
    if (e instanceof WooCommerceKeyRefusal) return { ok: true, result: { refusal: { status: e.status, error: message(e) } }, state: [], uses: [] };
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here) throws, and the caller reports it as its own failure. A call that ran
 * answers the contract's response: a probe's verdict and a sweep's outcome are its `result`, and a
 * call that failed is `ok: false`, carrying its status and who refused.
 */
export async function runWooCommerceCall(body: unknown, deps: WooCommerceCallDeps): Promise<ConnectorCallResponse> {
  if (typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'prepare') return runPrepare(body, deps);
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const req = parsed.data;
  if (req.provider !== WOOCOMMERCE_PROVIDER) throw new Error(`this connector serves ${WOOCOMMERCE_PROVIDER}, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', ...(deps.scope ? ['dispatch', ...(deps.state ? ['sweep'] : [])] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...woocommerceCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    const result = await runRole(req, options, deps);
    // State is written through the door the platform handed in, as the call runs: none in the answer.
    return { ok: true, result, state: [], uses: [] };
  } catch (e) {
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: WooCommerceCallOptions, deps: WooCommerceCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeWooCommerceSecret(req.secret, { ...options, fetch: deps.fetch });
  if (req.role === 'probe') {
    const { secret, ...connection } = req.connection;
    return probeWooCommerceConnection({ connection, secret, fetch: deps.fetch }, options);
  }
  if (req.role === 'sweep') {
    const outcome = await sweepWooCommerceScope(scopedContext(req.connection, req.binding.scopeId, req.binding, deps), options);
    const landed = outcome.ok ? outcome.products + outcome.orders + outcome.removed : 0;
    return { landed, more: outcome.ok ? !outcome.caughtUp : false, outcome };
  }
  if (req.role === 'dispatch') {
    await dispatchWooCommerceRequest(scopedContext(req.connection, req.scopeId, req.binding, deps), req.event, options);
    return null;
  }
  throw new ConnectorRefusal(`${req.role} is not served by the WooCommerce connector`);
}

type CallConnection = Extract<ConnectorScriptCallRequest, { role: 'dispatch' }>['connection'];
type CallBinding = Extract<ConnectorScriptCallRequest, { role: 'dispatch' }>['binding'];

function scopedContext(call: CallConnection, scopeId: ScopeId, binding: CallBinding, deps: WooCommerceCallDeps): ScopedConnectionContext {
  const door = deps.scope!;
  const { secret, ...connection } = call;
  const operation = binding?.operation ?? null;
  const invoke = async <O>(op: string, input?: unknown): Promise<O> => (await (await door(connection.id, scopeId)).invoke(op, input)) as O;
  return {
    connection,
    secret,
    fetch: deps.fetch,
    state: deps.state ?? noState,
    scope: { tenantId: connection.tenantId, scopeId, operation, options: binding?.options ?? {} },
    land: async <O>(input: unknown) => {
      if (operation === null) throw new ConnectorRefusal(`woocommerce: scope ${scopeId} has no binding, so there is no landing operation`);
      return invoke<O>(operation, input);
    },
    invoke,
    attachments: {
      upload: async () => {
        throw new ConnectorRefusal('woocommerce uploads no attachment');
      },
      open: async () => {
        throw new ConnectorRefusal('woocommerce reads no attachment');
      },
    },
  };
}

/** A dispatch keeps no state: reads find nothing, and a write is a bug. */
const noState: ConnectionContext['state'] = {
  get: async () => undefined,
  put: async () => {
    throw new Error('a woocommerce dispatch keeps no connector state');
  },
  list: async () => [],
};
