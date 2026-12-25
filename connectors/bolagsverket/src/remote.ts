import {
  CONNECTOR_CALL_MAX_USES,
  CONNECTOR_CALL_PATH,
  CONNECTOR_PROBE_PATH,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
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
 * The roles served are the ones Bolagsverket has: `probe-candidate`, `probe`, and `dispatch` (the lookup).
 * In process the lookup is handed a door into its scope and lands through it. On the script (D-73's TEST
 * pilot, behind the control plane's `CONNECTOR_DISPATCH_HOP`, set nowhere) it is handed none: it answers what
 * it would land (`land`), on a failure as on a success, and the platform lands it as the connection, through
 * the binding's operation, after the call. It has no `bind` hook (a binding takes no options) and its sweep calls
 * nothing, so the platform answers both itself.
 *
 * A call that ran and failed answers `ok: false` with what the drain decides from (the status, who
 * refused, the taxonomy code and permission key: contracts' `connectorCallFailureOf`), so the control
 * plane calls it in process the way a hop would and never needs the throw itself (#3377).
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

/**
 * The path a connector script answers what its version declares on: contracts' `CONNECTOR_DESCRIBE_PATH`
 * (B16), spelled here so this package's contracts floor does not move. `test/remote.test.ts` holds the
 * two equal.
 */
const DESCRIBE_PATH = '/internal/connector-describe';

/** What this version declares (contracts' `connectorScriptDescription`): it enforces a binding a probe carries. */
const DESCRIPTION = { provider: BOLAGSVERKET_PROVIDER, credentialBinding: true } as const;

/**
 * The roles this connector's own script serves (D-73: where a connector runs is a registration fact).
 * The control plane's registration reads this to know a script placement exists and which calls it may
 * place there; switches only select it. The probes on `CONNECTOR_PROBE_PATH`, selected by
 * `REMOTE_CONNECTORS`, and the lookup (`dispatch`) on `CONNECTOR_CALL_PATH`, selected by
 * `CONNECTOR_DISPATCH_HOP` as well (TEST pilot, set in no environment): the script is handed no door into
 * a scope, so it answers what it lands and the platform lands it.
 */
export const BOLAGSVERKET_SCRIPT_ROLES = ['probe', 'probe-candidate', 'dispatch'] as const;

/** The probes: what the script serves on `CONNECTOR_PROBE_PATH`, and in process with no scope door. */
const PROBE_ROLES: readonly string[] = ['probe', 'probe-candidate'];

/** What the script answers: the contract's response, what it declares, or a refusal of the call itself. */
export type ScriptAnswer =
  | { status: 200; body: ConnectorCallResponse }
  | { status: 200; body: typeof DESCRIPTION }
  | { status: 400 | 404 | 405; body: { error: string } };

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
  /**
   * The script's lookup (no scope door): what the dispatch lands is collected rather than invoked, and
   * answered (`land`) for the platform to land after the call. Never together with {@link scope}.
   */
  answerLandings?: true;
  now?: () => number;
}

/** One landing a lookup answers rather than invokes: contracts' `connectorCallLandings` entry. */
type AnsweredLanding = { operation: string; input: unknown };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here, an unknown configuration) is a 400 the platform reports as its own
 * failure, never as the tenant's credential being refused. A call that ran answers 200, whatever it
 * found: a probe's verdict is its result, and a dispatch that failed is `ok: false`.
 */
export async function runBolagsverketCall(body: unknown, deps: BolagsverketCallDeps): Promise<ScriptCallAnswer> {
  return runCall(body, deps, false);
}

/** A call's answer: never what the script declares, which only its describe door answers. */
export type ScriptCallAnswer = Exclude<ScriptAnswer, { body: typeof DESCRIPTION }>;

/** {@link runBolagsverketCall}, with the call's fetch held to its credential binding (`held`) on the script's door. */
async function runCall(body: unknown, deps: BolagsverketCallDeps, held: boolean): Promise<ScriptCallAnswer> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== BOLAGSVERKET_PROVIDER) return { status: 400, body: { error: `this connector serves ${BOLAGSVERKET_PROVIDER}, not ${req.provider}` } };
  const served: readonly string[] = deps.scope || deps.answerLandings ? [...PROBE_ROLES, 'dispatch'] : PROBE_ROLES;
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
  const outbound = held ? scriptCredentialFetch(deps.fetch, req, config) : deps.fetch;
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
  // The script's lookup lands nothing itself: each landing is kept, in order, and answered.
  const landed: AnsweredLanding[] = [];
  const collect: BolagsverketScopeDoor | undefined = deps.answerLandings
    ? async () => ({
        invoke: async (operation: string, input?: unknown) => {
          landed.push({ operation, input });
          return undefined;
        },
      })
    : undefined;
  // Spread rather than written out, as the failure's facts are: the floor's contracts have no field for it.
  const land = deps.answerLandings ? { land: landed } : {};
  try {
    const result = await runRole(req, config, fetch, collect ? { ...deps, scope: collect } : deps);
    // Bolagsverket keeps no connector state, so no call writes any.
    return { status: 200, body: { ok: true, result, state: [], uses, ...land } };
  } catch (e) {
    // The facts are spread rather than written out so this compiles against the floor's contracts,
    // whose answer type has no field for them; the contract at HEAD parses them.
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error: message(e), uses, ...connectorCallFailureOf(e), ...land } };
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
 * The script's door: a probe on `CONNECTOR_PROBE_PATH`; the lookup on `CONNECTOR_CALL_PATH`, handed no
 * scope and answering what it lands; or a `GET` of what this version declares (B16), which carries no
 * credential and calls nothing. Each path serves its own roles only. Another path is a 404 and another
 * method a 405, so a control plane timing a script deployed before the lookup reads it as such.
 */
export async function serveBolagsverketCall(path: string, method: string, body: unknown, fetch: FetchLike): Promise<ScriptAnswer> {
  if (path === DESCRIBE_PATH) return method === 'GET' ? { status: 200, body: DESCRIPTION } : { status: 405, body: { error: 'what a connector script declares is a GET' } };
  if (path !== CONNECTOR_PROBE_PATH && path !== CONNECTOR_CALL_PATH) {
    return { status: 404, body: { error: `this connector script serves ${CONNECTOR_PROBE_PATH} and ${CONNECTOR_CALL_PATH} only` } };
  }
  if (method !== 'POST') return { status: 405, body: { error: 'a connector call is a POST' } };
  const role = body !== null && typeof body === 'object' ? (body as { role?: unknown }).role : undefined;
  if (path === CONNECTOR_CALL_PATH) {
    if (role !== 'dispatch') return { status: 400, body: { error: `${CONNECTOR_CALL_PATH} serves the lookup (dispatch) only` } };
    return runCall(body, { fetch, answerLandings: true }, true);
  }
  if (role === 'dispatch') return { status: 400, body: { error: `a lookup (dispatch) is served on ${CONNECTOR_CALL_PATH}` } };
  return runCall(body, { fetch }, true);
}

/**
 * D-81 on the script's door: the call's fetch, held beside the credential the call carries, ENFORCING
 * on every call. The binding is the one the call carries (`credentialBinding`, B16, owner decision
 * 2026-12-08), which the control plane sends wherever it places a probe here; a call carrying none is
 * held to where this connector declares its client secret may go ({@link bolagsverketCredentialHosts},
 * under the call's own configuration). A request carrying a bound value somewhere the binding does not
 * admit is refused before it is sent, a redirect is followed by hand and judged hop by hop, and the
 * refusal is a failed use in the answer, as the control plane's own guard refuses in process. One
 * `credential-binding` line per refusal, `outcome: "refused"`, in the shape the control plane writes
 * (provider, connection, field, host, method, hop; never the value or the path). A declaration that
 * cannot be read sends nothing with the credential.
 */
function scriptCredentialFetch(fetch: FetchLike, req: ConnectorScriptCallRequest, config: BolagsverketConfig): FetchLike {
  const { secret, connectionId } = req.role === 'probe-candidate' ? { secret: req.secret, connectionId: null } : { secret: req.connection.secret, connectionId: req.connection.id };
  // Read structurally, so this package's contracts floor does not move; the contract at HEAD has parsed it.
  const carried = (req as { credentialBinding?: CredentialBoundFetchOptions['bindings'] }).credentialBinding;
  let bindings: CredentialBoundFetchOptions['bindings'];
  if (carried) {
    bindings = carried;
  } else {
    try {
      // The connector's own declaration, as the control plane's registration reads it: structural here,
      // so this package's contracts floor does not move.
      bindings = bolagsverketCredentialHosts(config) as unknown as CredentialBoundFetchOptions['bindings'];
    } catch (e) {
      console.warn(JSON.stringify({ connector: 'credential-binding', provider: BOLAGSVERKET_PROVIDER, connectionId, outcome: 'unreadable-refused', error: message(e) }));
      return async () => {
        throw new Error(`${BOLAGSVERKET_PROVIDER}: the hosts this credential may be sent to could not be read, so nothing is sent with it (D-81)`);
      };
    }
  }
  return credentialBoundFetch(fetch, {
    provider: BOLAGSVERKET_PROVIDER,
    secret,
    bindings,
    enforce: true,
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
          outcome: 'refused',
          admits: v.binding.hosts,
        }),
      ),
  });
}
