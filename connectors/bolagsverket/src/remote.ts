import {
  CONNECTOR_CALL_MAX_USES,
  CONNECTOR_PROBE_PATH,
  connectorScriptCallRequest,
  errorCodeOf,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type ErrorCode,
  type PlatformRequestFailureOrigin,
} from '@substrat-run/contracts';
import {
  ConnectorRefusal,
  credentialBoundFetch,
  isConnectorRefusal,
  settleConnectionUse,
  type ConnectionContext,
  type CredentialBoundFetchOptions,
  type FetchLike,
  type ScopedConnectionContext,
} from '@substrat-run/kernel';
import { BOLAGSVERKET_ENVIRONMENTS, resolveEndpoints, type BolagsverketConfig } from './config.js';
import { BOLAGSVERKET_PROVIDER, probeBolagsverketConnection, probeBolagsverketSecret } from './connector.js';
import { bolagsverketCredentialHosts } from './credential-hosts.js';
import { dispatchBolagsverketLookup } from './dispatch.js';

/**
 * Bolagsverket over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`).
 *
 * {@link runBolagsverketCall} is the connector's whole surface to the platform, and both placements
 * run it: the control plane calls it in its own process, and the connector's script
 * (`script.ts`, docs/rfc/connector-scripts.md) serves it behind the router, with an outbound policy
 * naming {@link bolagsverketEgressHosts}. Everything a call needs arrives in it: the credential
 * (`secret`, or the opened `connection.secret`), the deployment's configuration (`config`, on a
 * dispatch as on a probe), and on a scoped call the binding. It holds nothing between calls: a fresh client per call, so no token
 * outlives the request it was minted for.
 *
 * The roles served are the ones Bolagsverket has: `probe-candidate`, `probe`, and `dispatch` when the
 * caller hands a door into the scope (the control plane does; the script, which phase 1 gives no
 * scoped roles, does not). It has no `bind` hook (a binding takes no options) and its sweep calls
 * nothing, so the platform answers both itself.
 *
 * A call that ran and failed answers `ok: false` with what the drain decides from (the status, who
 * refused, the taxonomy code: {@link bolagsverketFailureOf}), so the control plane calls it in
 * process the way a hop would and never needs the throw itself (#3377).
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

/** The configuration a call carries, from the control plane's own options. */
export function bolagsverketCallConfig(config: BolagsverketConfig): Record<string, string> {
  return {
    environment: config.environment ?? 'prod',
    ...(config.tokenUrl ? { tokenUrl: config.tokenUrl } : {}),
    ...(config.apiBase ? { apiBase: config.apiBase } : {}),
  };
}

/** The options a call's configuration names. An unknown key or environment is refused, never defaulted. */
export function bolagsverketConfigOf(config: Record<string, string> | undefined): BolagsverketConfig {
  const { environment, tokenUrl, apiBase, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Bolagsverket configuration: ${unknown.join(', ')}`);
  if (environment !== undefined && !Object.hasOwn(BOLAGSVERKET_ENVIRONMENTS, environment)) {
    throw new Error(`unknown Bolagsverket environment '${environment}'`);
  }
  return {
    ...(environment ? { environment: environment as BolagsverketConfig['environment'] } : {}),
    ...(tokenUrl ? { tokenUrl } : {}),
    ...(apiBase ? { apiBase } : {}),
  };
}

/** The hosts a call under `config` reaches: the token host and the API host, nothing else. */
export function bolagsverketEgressHosts(config: BolagsverketConfig): string[] {
  const { tokenUrl, apiBase } = resolveEndpoints(config);
  return [...new Set([new URL(tokenUrl).hostname, new URL(apiBase).hostname])];
}

const ERROR_MAX = 600;

/** What the script answers: the contract's response, or a refusal of the call itself. */
export type ScriptAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400 | 404 | 405; body: { error: string } };

/**
 * The scope a dispatch lands in, opened as the connection: the control plane's
 * `host.getConnectorScope`, narrowed to the one scope the call names. Absent where nothing can be
 * landed, which refuses the scoped roles.
 */
export type BolagsverketScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

export interface BolagsverketCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /**
   * The configuration for a call that carries none. A call's own `config` wins: the control plane
   * sends it on every call, a dispatch included (#3377), so this is a caller's default, never an
   * override.
   */
  config?: BolagsverketConfig;
  scope?: BolagsverketScopeDoor;
  now?: () => number;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * What a failed call says beside its message (#3377): the status, who refused (#841), and the
 * taxonomy code of a refusal that was the platform's. The drain decides a dispatch's terminality
 * and attribution from exactly these, so a call answers them rather than throwing, in process and
 * over a hop alike.
 *
 * Read by the rules the drain reads a throw by (control-plane-api's `attributeFailure`), so the
 * answer settles as the throw would have: a `ControlPlaneError` or a taxonomy code is the
 * platform's (a landing the scope refused), a bare status is the provider's (`BolagsverketError`),
 * anything else is `unknown`. Only an HTTP status is carried: a `BolagsverketError` that sent
 * nothing has status 0, which the drain never read as terminal either.
 *
 * Declared here rather than read off the contract's type, because the oldest contracts this
 * connector compiles against (`lint:peer-floor`) predates the fields.
 */
export function bolagsverketFailureOf(e: unknown): { status?: number; origin: PlatformRequestFailureOrigin; code?: ErrorCode } {
  const raw = (e as { status?: unknown } | null)?.status;
  const status = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  const http = status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {};
  const code = errorCodeOf(e);
  if (code !== undefined) return { ...http, origin: 'platform', code };
  if ((e as { name?: unknown } | null)?.name === 'ControlPlaneError') return { ...http, origin: 'platform' };
  if (status !== undefined) return { ...http, origin: 'provider' };
  return { origin: 'unknown' };
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here, an unknown configuration) is a 400 the platform reports as its own
 * failure, never as the tenant's credential being refused. A call that ran answers 200, whatever it
 * found: a probe's verdict is its result, and a dispatch that failed is `ok: false`.
 */
export async function runBolagsverketCall(body: unknown, deps: BolagsverketCallDeps): Promise<ScriptAnswer> {
  return runCall(body, deps, false);
}

/** {@link runBolagsverketCall}, with the call's fetch observed against its credential binding (`observe`) on the script's door. */
async function runCall(body: unknown, deps: BolagsverketCallDeps, observe: boolean): Promise<ScriptAnswer> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== BOLAGSVERKET_PROVIDER) return { status: 400, body: { error: `this connector serves ${BOLAGSVERKET_PROVIDER}, not ${req.provider}` } };
  const served = deps.scope ? ['probe', 'probe-candidate', 'dispatch'] : ['probe', 'probe-candidate'];
  if (!served.includes(req.role)) {
    return { status: 400, body: { error: `${req.role} is not served by this connector here; it serves ${served.join(', ')}` } };
  }
  let config: BolagsverketConfig;
  try {
    config = 'config' in req && req.config !== undefined ? bolagsverketConfigOf(req.config) : (deps.config ?? {});
  } catch (e) {
    return { status: 400, body: { error: message(e) } };
  }

  const uses: ConnectionUseOutcomeWire[] = [];
  // Beneath the recording below, so every request the provider is sent is still a use.
  const outbound = observe ? observedCredentialFetch(deps.fetch, req, config) : deps.fetch;
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    const record = (settled: Parameters<typeof settleConnectionUse>[2]) => {
      const use = settleConnectionUse(BOLAGSVERKET_PROVIDER, Math.max(0, Date.now() - started), settled);
      if (uses.length < CONNECTOR_CALL_MAX_USES) uses.push(use.ok ? use : { ...use, error: use.error.slice(0, ERROR_MAX) });
    };
    try {
      const response = await outbound(input, init);
      record({ response });
      return response;
    } catch (error) {
      record({ error });
      throw error;
    }
  };
  try {
    const result = await runRole(req, config, fetch, deps);
    // Bolagsverket keeps no connector state, so no call writes any.
    return { status: 200, body: { ok: true, result, state: [], uses } };
  } catch (e) {
    // The facts are spread rather than written out so this compiles against the floor's contracts,
    // whose answer type has no field for them; the contract at HEAD parses them.
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error: message(e), uses, ...bolagsverketFailureOf(e) } };
  }
}

async function runRole(req: ConnectorScriptCallRequest, config: BolagsverketConfig, fetch: FetchLike, deps: BolagsverketCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeBolagsverketSecret(req.secret, { ...config, fetch });
  if (req.role === 'probe') return probeBolagsverketConnection({ secret: req.connection.secret, fetch }, config);
  if (req.role !== 'dispatch' || !deps.scope) throw new ConnectorRefusal(`${req.role} is not served by the Bolagsverket connector`);
  const door = deps.scope;
  const { secret, ...connection } = req.connection;
  const scopeId = req.scopeId;
  const operation = req.binding?.operation ?? null;
  const invoke = async <O>(op: string, input?: unknown): Promise<O> => (await (await door(connection.id, scopeId)).invoke(op, input)) as O;
  const ctx: ScopedConnectionContext = {
    connection,
    secret,
    fetch,
    state: noState,
    scope: { tenantId: connection.tenantId, scopeId, operation, options: req.binding?.options ?? {} },
    land: async <O>(input: unknown) => {
      if (operation === null) throw new ConnectorRefusal(`bolagsverket: scope ${scopeId} has no binding, so there is no landing operation`);
      return invoke<O>(operation, input);
    },
    invoke,
    attachments: {
      upload: async () => {
        throw new ConnectorRefusal('bolagsverket uploads no attachment');
      },
      open: async () => {
        throw new ConnectorRefusal('bolagsverket reads no attachment');
      },
    },
  };
  await dispatchBolagsverketLookup(ctx, req.event, { ...config, ...(deps.now ? { now: deps.now } : {}) });
  return null;
}

/** Bolagsverket keeps no connector state: reads find nothing, and a write is a bug. */
const noState: ConnectionContext['state'] = {
  get: async () => undefined,
  put: async () => {
    throw new Error('bolagsverket keeps no connector state');
  },
  list: async () => [],
};

/**
 * The script's door: one HTTP call, served with no scope (phase 1 carries no scoped role over the
 * hop). Another path is a 404 and another method a 405.
 */
export async function serveBolagsverketCall(path: string, method: string, body: unknown, fetch: FetchLike): Promise<ScriptAnswer> {
  if (path !== CONNECTOR_PROBE_PATH) return { status: 404, body: { error: `this connector script serves ${CONNECTOR_PROBE_PATH} only` } };
  if (method !== 'POST') return { status: 405, body: { error: 'a connector call is a POST' } };
  return runCall(body, { fetch }, true);
}

/**
 * D-81 on the script's door: the call's fetch, held beside the credential the call carries to where
 * this connector declares its client secret may go ({@link bolagsverketCredentialHosts}, under the
 * call's own configuration), and OBSERVING only. Every request is sent exactly as it would be without
 * it, and each that carries the secret somewhere the binding does not admit is one
 * `credential-binding` warn line in the shape the control plane writes (provider, connection, field,
 * host, method, hop; never the value or the path).
 *
 * In process the control plane holds the fetch it hands this connector itself (its `guard`), observing
 * or enforcing per `CREDENTIAL_BINDING_ENFORCE`; a call to the script carries the credential out of
 * that process, and nothing held it here. It cannot enforce: that setting is the control plane's,
 * this script declares no binding or variable to read it from, and the call carries none.
 */
function observedCredentialFetch(fetch: FetchLike, req: ConnectorScriptCallRequest, config: BolagsverketConfig): FetchLike {
  const { secret, connectionId } = req.role === 'probe-candidate' ? { secret: req.secret, connectionId: null } : { secret: req.connection.secret, connectionId: req.connection.id };
  let bindings: CredentialBoundFetchOptions['bindings'];
  try {
    // The connector's own declaration, as the control plane's registration reads it: structural here,
    // so this package's contracts floor does not move.
    bindings = bolagsverketCredentialHosts(config) as unknown as CredentialBoundFetchOptions['bindings'];
  } catch (e) {
    console.warn(JSON.stringify({ connector: 'credential-binding', provider: BOLAGSVERKET_PROVIDER, connectionId, outcome: 'unreadable-observed', error: message(e) }));
    return fetch;
  }
  return credentialBoundFetch(fetch, {
    provider: BOLAGSVERKET_PROVIDER,
    secret,
    bindings,
    enforce: false,
    onViolation: (v) =>
      console.warn(
        JSON.stringify({
          connector: 'credential-binding',
          provider: v.provider,
          connectionId,
          field: v.field,
          host: v.host,
          method: v.method,
          hop: v.hop,
          outcome: 'observed',
          admits: v.binding.hosts,
        }),
      ),
  });
}
