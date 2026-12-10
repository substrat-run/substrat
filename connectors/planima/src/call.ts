import {
  CONNECTOR_CALL_MAX_USES,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { isConnectorRefusal, settleConnectionUse, type FetchLike } from '@substrat-run/kernel';
import { bindingKey } from './binding.js';
import {
  planimaBindingFromCall,
  planimaBindingOptions,
  probePlanimaConnection,
  probePlanimaSecret,
  sweepPlanimaConnection,
  type PlanimaBinding,
  type PlanimaPlanPage,
  type PlanimaReadOptions,
  type PlanimaSyncResult,
} from './index.js';

/**
 * Planima over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), for the roles the control plane calls it through: `probe-candidate`, `probe` and
 * `sweep-connection`. Everything a call needs arrives in it — the credential, the deployment's
 * configuration (`config.apiBase`, absent for the real host) and, for a sweep, every binding and the
 * state that holds each one's cursor. Nothing is handed beside a call but the egress it is made
 * through and, in a test, the clocks.
 *
 * A `sweep-connection` answers the role's result (per changed scope, the pages and the cursor write
 * that follows them; `more: false`) with Planima's own `report` beside it: what each scope read, which
 * plans were unchanged, which scopes failed to read. It is served in process only: the wire's cap on
 * one answer (500 landings) is below what one large plan pages into, so it is not carried over a hop,
 * where that cap holds.
 *
 * Planima has no dispatch (it never writes to the provider) and no bind hook.
 *
 * A call that ran and failed answers `ok: false` with what the drain decides from (the HTTP status, who
 * refused, and the taxonomy code and permission key of a refusal that was the platform's: contracts'
 * `connectorCallFailureOf`). It is never thrown, so the control plane calls it in process the way a hop
 * would (#3377).
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

const ERROR_MAX = 600;

/** What a call answers: the contract's response, or a refusal of the call itself. */
export type PlanimaCallAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400; body: { error: string } };

/** The configuration a call carries: only an override of the provider host, when there is one. */
export function planimaCallConfig(options: { apiBase?: string }): Record<string, string> {
  return options.apiBase ? { apiBase: options.apiBase } : {};
}

/**
 * What a `sweep-connection` call answers (#3376's result, #3377): per scope whose plan changed, the
 * pages its binding's operation lands in order and the cursor write that applies once every one of
 * them landed; `more` is always false, since one call reads every binding's whole plan. `report` is
 * Planima's own, for the sweep's record: what each changed scope read (`changed`), the plans that were
 * unchanged, and the scopes whose read failed or whose binding did not read as Planima's.
 */
export interface PlanimaConnectionSweepResult {
  scopes: { scopeId: string; land: PlanimaPlanPage[]; state: { key: string; value: unknown }[] }[];
  more: false;
  report: { changed: PlanimaSyncResult[]; unchanged: PlanimaSyncResult[]; failed: { scopeId: string; error: string }[] };
}

export interface PlanimaCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /** Tests only: the clocks a sweep's reads date and throttle by. Never the provider host, which the call carries. */
  clocks?: Pick<PlanimaReadOptions, 'now' | 'sleep'>;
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
  if (req.role !== 'probe' && req.role !== 'probe-candidate' && req.role !== 'sweep-connection') {
    return { status: 400, body: { error: `${req.role} is not served by the planima connector over the contract; it serves probe, probe-candidate, sweep-connection` } };
  }
  // Read structurally: a `sweep-connection` call carries `config` only since #3377, past this package's peer floor.
  const config = (req as { config?: Record<string, string> }).config;
  const apiBase = config?.apiBase;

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
    if (req.role === 'sweep-connection') {
      const result = await sweepConnectionCall(req, fetch, { ...deps.clocks, ...options });
      // Every write is a scope's cursor, applied only once that scope landed: the answer writes none itself.
      return { status: 200, body: { ok: true, result, state: [], uses } };
    }
    const result =
      req.role === 'probe-candidate'
        ? await probePlanimaSecret(req.secret, { ...options, fetch })
        : await probePlanimaConnection({ secret: req.connection.secret, fetch }, options);
    // A probe changes no state, so it writes none.
    return { status: 200, body: { ok: true, result, state: [], uses } };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error, uses, ...connectorCallFailureOf(e) } };
  }
}

/**
 * One whole-connection sweep, from the call alone: each binding rebuilt from the binding the call
 * carries and the cursor in the state it carries, read against the provider on one rate window, and
 * answered in the role's shape. A binding whose options are not Planima's is reported failed and read
 * no further; the others are read as if it were absent.
 */
async function sweepConnectionCall(
  req: Extract<ConnectorScriptCallRequest, { role: 'sweep-connection' }>,
  fetch: FetchLike,
  options: PlanimaReadOptions,
): Promise<PlanimaConnectionSweepResult> {
  const rows = new Map(req.state.map((e) => [e.key, e.value]));
  const bindings: PlanimaBinding[] = [];
  const unread: { scopeId: string; error: string }[] = [];
  for (const b of req.bindings) {
    const parsed = planimaBindingOptions.safeParse(b.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      unread.push({ scopeId: b.scopeId, error: `its binding's options do not read as Planima's: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() });
      continue;
    }
    bindings.push(planimaBindingFromCall(req.connection, b, parsed.data, rows.get(bindingKey(b.scopeId))));
  }
  const swept = await sweepPlanimaConnection({ connection: req.connection, secret: req.connection.secret, fetch, bindings }, options);
  return {
    scopes: swept.scopes.map((s) => ({ scopeId: s.scopeId, land: s.land, state: Object.entries(s.state).map(([key, value]) => ({ key, value })) })),
    more: false,
    report: { changed: swept.scopes.map((s) => s.sync), unchanged: swept.unchanged, failed: [...unread, ...swept.failed] },
  };
}
