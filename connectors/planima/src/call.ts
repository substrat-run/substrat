import {
  CONNECTOR_CALL_MAX_USES,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
} from '@substrat-run/contracts';
import { isConnectorRefusal, settleConnectionUse, type FetchLike } from '@substrat-run/kernel';
import { probePlanimaConnection, probePlanimaSecret } from './index.js';

/**
 * Planima over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), for the roles the control plane calls it through: `probe-candidate` and `probe`. Everything
 * a probe needs arrives in the call — the credential, and the deployment's configuration
 * (`config.apiBase`, absent for the real host).
 *
 * Planima has no dispatch (it never writes to the provider) and no bind hook. Its sweep is the
 * `sweep-connection` role's shape served in process (`sweepPlanimaConnection`): the wire's caps on
 * one answer (500 landings) are below what one large plan pages into, so it is not carried over a
 * hop, where those caps hold.
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

const ERROR_MAX = 600;

/** What a call answers: the contract's response, or a refusal of the call itself. */
export type PlanimaCallAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400; body: { error: string } };

/** The configuration a probe call carries: only an override of the provider host, when there is one. */
export function planimaCallConfig(options: { apiBase?: string }): Record<string, string> {
  return options.apiBase ? { apiBase: options.apiBase } : {};
}

export interface PlanimaCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /** In process only: throw what the probe threw instead of answering `ok: false`. */
  rethrow?: boolean;
}

/**
 * Serve one call. A call the contract does not admit, or a role Planima does not serve, is a 400 the
 * platform reports as its own failure, never as the tenant's credential being refused. A probe that
 * ran answers 200 with its verdict.
 */
export async function runPlanimaCall(body: unknown, deps: PlanimaCallDeps): Promise<PlanimaCallAnswer> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== 'planima') return { status: 400, body: { error: `this connector serves planima, not ${req.provider}` } };
  if (req.role !== 'probe' && req.role !== 'probe-candidate') {
    return { status: 400, body: { error: `${req.role} is not served by the planima connector over the contract; it serves probe, probe-candidate` } };
  }
  const apiBase = req.config?.apiBase;

  const uses: ConnectionUseOutcomeWire[] = [];
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    const record = (settled: Parameters<typeof settleConnectionUse>[2]) => {
      const use = settleConnectionUse('planima', Math.max(0, Date.now() - started), settled);
      if (uses.length < CONNECTOR_CALL_MAX_USES) uses.push(use.ok ? use : { ...use, error: use.error.slice(0, ERROR_MAX) });
    };
    try {
      const response = await deps.fetch(input, init);
      record({ response });
      return response;
    } catch (error) {
      record({ error });
      throw error;
    }
  };
  try {
    const options = apiBase ? { apiBase } : {};
    const result =
      req.role === 'probe-candidate'
        ? await probePlanimaSecret(req.secret, { ...options, fetch })
        : await probePlanimaConnection({ secret: req.connection.secret, fetch }, options);
    // A probe changes no state, so it writes none.
    return { status: 200, body: { ok: true, result, state: [], uses } };
  } catch (e) {
    if (deps.rethrow) throw e;
    const error = (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error, uses } };
  }
}
