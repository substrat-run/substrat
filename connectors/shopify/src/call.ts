import { connectorCallFailureOf, connectorScriptCallRequest, z, type ConnectorCallResponse, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type ConnectionContext, type FetchLike, type ScopedConnectionContext } from '@substrat-run/kernel';
import { SHOPIFY_PROVIDER, ShopifyKeyRefusal, prepareShopifyCandidate, probeShopifyConnection, probeShopifySecret, sweepShopifyScope, type ShopifyCallOptions } from './index.js';

/**
 * Shopify over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`, #3377),
 * shaped as WooCommerce's `runWooCommerceCall`.
 *
 * {@link runShopifyCall} is the connector's whole surface to the platform. The control plane calls it
 * in its own process, one opened connection per call. Nothing else of the platform is handed in: no
 * `ScopeHost`, no `HostAdmin`, no tenant to choose. The roles served:
 *
 * - `prepare` (contracts' `connectorPrepareCall`): a credential kept under the shop's own name, before
 *   it is checked and stored ({@link prepareShopifyCandidate}), as WooCommerce's is: a credential it will
 *   not store is the call's `result`, a `refusal`, and the call is made in the control plane's process alone.
 * - `probe-candidate` and `probe`: the connect-time check and the stored connection's.
 * - `sweep`: one bound scope's poll ({@link sweepShopifyScope}). Its `result` is a `connectorSweepResult`
 *   (`landed`, `more`) with the scope's outcome beside it.
 *
 * Shopify is read-only, so there is no `dispatch`. A sweep needs two doors the caller hands in, which
 * the contract does not carry over a hop yet: the scope it lands in (`scope`) and the connection's
 * state for that scope (`state`). `sweep-connection` (#3376) is not served, for WooCommerce's reason:
 * the walk decides per record whether to wait at it or move past it from that record's own landing.
 *
 * Every provider call, the token mint included, goes through `fetch`, which the platform records as a
 * use of the connection as it is made, so the answer reports none again.
 */

/** A door into the one scope a scoped call is for, opened as the connection. */
export type ShopifyScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

export interface ShopifyCallDeps {
  /** The fetch the shop is called through; the platform records each call made through it. */
  fetch: FetchLike;
  /** The configuration for a call that carries none (the control plane sends no `config` on this connector's sweep). */
  options?: ShopifyCallOptions;
  /** The scope a sweep lands in. Absent, a sweep is refused. */
  scope?: ShopifyScopeDoor;
  /** The connection's state for the scope a `sweep` is for. Absent, a sweep is refused. */
  state?: ConnectionContext['state'];
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/** The options a call's configuration names. Shopify has none: the shop is the credential's. */
export function shopifyCallOptionsOf(config: Record<string, string> | undefined): ShopifyCallOptions {
  const unknown = Object.keys(config ?? {});
  if (unknown.length > 0) throw new Error(`unknown Shopify configuration: ${unknown.join(', ')}`);
  return {};
}

/**
 * The contract's `prepare` call (`connectorPrepareCall` in contracts), as this connector reads it. Its
 * own copy because the role is newer than this connector's peer floor; as strict as the contract's.
 */
const prepareCall = z
  .object({
    role: z.literal('prepare'),
    provider: z.literal('shopify'),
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

/** A `prepare` call: the credential to store, or why it will not be, as the call's result. */
async function runPrepare(body: object, deps: ShopifyCallDeps): Promise<ConnectorCallResponse> {
  const { provider } = body as { provider?: unknown };
  if (typeof provider === 'string' && provider !== SHOPIFY_PROVIDER) throw new Error(`this connector serves ${SHOPIFY_PROVIDER}, not ${provider}`);
  const parsed = prepareCall.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const { candidate, previous, config } = parsed.data;
  const options = { ...deps.options, ...shopifyCallOptionsOf(config) };
  try {
    return { ok: true, result: await prepareShopifyCandidate({ ...options, fetch: deps.fetch })(candidate, previous), state: [], uses: [] };
  } catch (e) {
    if (e instanceof ShopifyKeyRefusal) return { ok: true, result: { refusal: { status: e.status, error: message(e) } }, state: [], uses: [] };
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here) throws, and the caller reports it as its own failure. A call that ran
 * answers the contract's response: a probe's verdict and a sweep's outcome are its `result`.
 */
export async function runShopifyCall(body: unknown, deps: ShopifyCallDeps): Promise<ConnectorCallResponse> {
  if (typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'prepare') return runPrepare(body, deps);
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const req = parsed.data;
  if (req.provider !== SHOPIFY_PROVIDER) throw new Error(`this connector serves ${SHOPIFY_PROVIDER}, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', ...(deps.scope && deps.state ? ['sweep'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...shopifyCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    const result = await runRole(req, options, deps);
    // State is written through the door the platform handed in, as the call runs: none in the answer.
    return { ok: true, result, state: [], uses: [] };
  } catch (e) {
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: ShopifyCallOptions, deps: ShopifyCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeShopifySecret(req.secret, { ...options, fetch: deps.fetch });
  if (req.role === 'probe') {
    const { secret, ...connection } = req.connection;
    return probeShopifyConnection({ connection, secret, fetch: deps.fetch }, options);
  }
  if (req.role !== 'sweep') throw new ConnectorRefusal(`${req.role} is not served by the Shopify connector`);
  const outcome = await sweepShopifyScope(scopedContext(req, deps), options);
  const landed = outcome.ok ? outcome.products + outcome.orders + outcome.removed : 0;
  return { landed, more: outcome.ok ? !outcome.caughtUp : false, outcome };
}

function scopedContext(req: Extract<ConnectorScriptCallRequest, { role: 'sweep' }>, deps: ShopifyCallDeps): ScopedConnectionContext {
  const door = deps.scope!;
  const { secret, ...connection } = req.connection;
  const { scopeId, operation } = req.binding;
  const invoke = async <O>(op: string, input?: unknown): Promise<O> => (await (await door(connection.id, scopeId)).invoke(op, input)) as O;
  return {
    connection,
    secret,
    fetch: deps.fetch,
    state: deps.state!,
    scope: { tenantId: connection.tenantId, scopeId, operation, options: req.binding.options },
    land: async <O>(input: unknown) => invoke<O>(operation, input),
    invoke,
    attachments: {
      upload: async () => {
        throw new ConnectorRefusal('shopify uploads no attachment');
      },
      open: async () => {
        throw new ConnectorRefusal('shopify reads no attachment');
      },
    },
  };
}
