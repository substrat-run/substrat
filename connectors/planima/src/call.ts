import {
  CONNECTOR_CALL_MAX_USES,
  CONNECTOR_CONNECTION_SWEEP_MAX_LANDS,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { isConnectorRefusal, settleConnectionUse, type FetchLike } from '@substrat-run/kernel';
import { bindingKey } from './binding.js';
import { walkKey } from './walk.js';
import {
  passClock,
  planimaBindingFromCall,
  planimaBindingOptions,
  probePlanimaConnection,
  probePlanimaSecret,
  readPlanimaScope,
  sweepPlanimaConnection,
  type PlanimaBinding,
  type PlanimaPlanPage,
  type PlanimaReadOptions,
  type PlanimaSyncResult,
  type PlanimaUnfinishedRead,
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
 * that follows them; `more` while a plan is still to be read or landed) with Planima's own `report` beside it: what each scope read, which
 * plans were unchanged, which scopes failed to read. That is the in-process answer, up to 100 bindings
 * a call, with no cap on landings.
 *
 * Over a hop (`hop: true`, the connector's own script, `PLANIMA_SCRIPT_ROLES`) the answer is the wire's,
 * which is strict and has no place for one scope's failure beside another's landings, so a call carries
 * ONE binding: a read that fails is the call's own failure, its status and origin kept (and what that
 * call read is read again), and an answer stays under the wire's cap on landings (500 pages of up to 500
 * actions; a plan past it lands over several calls, one to a pass). Planima meters per token, so the pass's rate window travels between calls as connection state
 * (`PLANIMA_RATE_WINDOW_KEY`), carried in and written back by each call that ran.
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

// The runtime's own, declared rather than taken from a runtime's type package (this package compiles
// against no platform's globals): the one line a call writes about the uses its answer could not carry.
declare const console: { warn(line: string): void };

/**
 * The roles Planima's own script serves (D-73: read by the control plane's registration as the
 * script's placement, never re-listed there). The sweep only: its probes stay in the control plane's
 * process, where they are a contract call already.
 */
export const PLANIMA_SCRIPT_ROLES = ['sweep-connection'] as const;

/**
 * The connection-state row a `sweep-connection` call over a hop carries Planima's rate window in, and
 * writes it back to: when each of the last requests on the token went out. Outside the bindings'
 * prefix, so no binding read ever takes it for one.
 */
export const PLANIMA_RATE_WINDOW_KEY = 'planima:rate-window';
/** How many send times the window keeps: Planima's limit is 10 requests in 10 seconds. */
const RATE_WINDOW_MAX = 10;

/** What a call answers: the contract's response, or a refusal of the call itself. */
export type PlanimaCallAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400; body: { error: string } };

/** The configuration a call carries: only an override of the provider host, when there is one. */
export function planimaCallConfig(options: { apiBase?: string }): Record<string, string> {
  return options.apiBase ? { apiBase: options.apiBase } : {};
}

/**
 * What a `sweep-connection` call answers (#3376's result, #3377): per scope whose plan changed, the
 * pages its binding's operation lands in order and the state write that applies once every one of
 * them landed (its cursor, or how far a plan too large for one pass has come); `more` is true while a
 * plan is still to be read or landed. `report` is Planima's own, for the sweep's record: what each scope
 * whose whole plan landed read (`changed`), the plans that were unchanged, those the pass ended in
 * (`unfinished`), and the scopes whose read failed or whose binding did not read as Planima's.
 */
export interface PlanimaConnectionSweepResult {
  scopes: { scopeId: string; land: PlanimaPlanPage[]; state: { key: string; value: unknown }[] }[];
  more: boolean;
  report: { changed: PlanimaSyncResult[]; unchanged: PlanimaSyncResult[]; unfinished: PlanimaUnfinishedRead[]; failed: { scopeId: string; error: string; whole?: true }[] };
}

export interface PlanimaCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /** Tests only: the clocks a sweep's reads date and throttle by, and its share of a pass. Never the provider host, which the call carries. */
  clocks?: Pick<PlanimaReadOptions, 'now' | 'sleep' | 'passMs'>;
  /**
   * The call crossed a hop (the connector's script): a `sweep-connection` answers the wire's strict
   * result, for the one binding it carries, and its rate window as a state write. Absent in process.
   */
  hop?: boolean;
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
  /** Uses past the cap that made room for a later one; written as one log line when the call ends. */
  let dropped = 0;
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    const record = (settled: Parameters<typeof settleConnectionUse>[2]) => {
      const use = settleConnectionUse('planima', Math.max(0, Date.now() - started), settled);
      // An answer carries at most CONNECTOR_CALL_MAX_USES. Past it, the oldest SUCCESS makes room: a
      // failure, and the call's last outcome, which connection health reads, always reach the answer.
      // Over a hop the answer is the only record of a call's uses, so a sweep that failed late is never
      // recorded as a run of successes (a large plan makes `1 + 3 × facilities` requests).
      if (uses.length >= CONNECTOR_CALL_MAX_USES) {
        const success = uses.findIndex((u) => u.ok);
        uses.splice(success === -1 ? 0 : success, 1);
        dropped += 1;
      }
      uses.push(use.ok ? use : { ...use, error: use.error.slice(0, ERROR_MAX) });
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
    if (req.role === 'sweep-connection' && deps.hop) {
      if (req.bindings.length !== 1) return { status: 400, body: { error: `a sweep-connection call over a hop carries one binding, not ${req.bindings.length}` } };
      const { result, window, before } = await sweepOneOverHop(req, fetch, { ...deps.clocks, ...options });
      // The call's own writes land before its pages do: the rate window, and what a landing is about to send.
      const state = [{ key: PLANIMA_RATE_WINDOW_KEY, value: window as unknown }, ...Object.entries(before).map(([key, value]) => ({ key, value }))];
      return { status: 200, body: { ok: true, result, state, uses } };
    }
    if (req.role === 'sweep-connection') {
      const { result, attempted } = await sweepConnectionCall(req, fetch, { ...deps.clocks, ...options });
      // A scope's cursor and progress are its own writes, applied only once it landed. The answer itself
      // writes whose turn it was, which holds whether or not the landing does.
      return { status: 200, body: { ok: true, result, state: Object.entries(attempted).map(([key, value]) => ({ key, value })), uses } };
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
  } finally {
    // Over a hop the answer is the only record of a call's uses, and it has no field for the ones it
    // dropped, so their count is said where the script's logs keep it. In process the egress recorded
    // every request already and nothing reads the answer's uses, so nothing was lost and nothing is said.
    if (deps.hop && dropped > 0) console.warn(JSON.stringify({ connector: 'planima', role: req.role, usesDropped: dropped, usesAnswered: uses.length }));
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
): Promise<{ result: PlanimaConnectionSweepResult; attempted: Record<string, unknown> }> {
  const rows = new Map(req.state.map((e) => [e.key, e.value]));
  const bindings: PlanimaBinding[] = [];
  const unread: { scopeId: string; error: string; whole: true }[] = [];
  for (const b of req.bindings) {
    const parsed = planimaBindingOptions.safeParse(b.options);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      unread.push({ scopeId: b.scopeId, error: `its binding's options do not read as Planima's: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim(), whole: true });
      continue;
    }
    bindings.push(planimaBindingFromCall(req.connection, b, parsed.data, rows.get(bindingKey(b.scopeId))));
  }
  const swept = await sweepPlanimaConnection({ connection: req.connection, secret: req.connection.secret, fetch, bindings, walks: new Map(bindings.map((b) => [b.scopeId, rows.get(walkKey(b.scopeId))])) }, options);
  return {
    result: {
      scopes: swept.scopes.map((s) => ({ scopeId: s.scopeId, land: s.land, state: Object.entries(s.state).map(([key, value]) => ({ key, value })) })),
      more: swept.more,
      report: { changed: swept.scopes.map((s) => s.sync).filter((s) => s.changed), unchanged: swept.unchanged, unfinished: swept.unfinished, failed: [...unread, ...swept.failed] },
    },
    attempted: swept.attempted,
  };
}

/** The window a call carried, as send times; anything that does not read as one starts an empty window. */
function carriedWindow(req: Extract<ConnectorScriptCallRequest, { role: 'sweep-connection' }>): number[] {
  const carried = req.state.find((e) => e.key === PLANIMA_RATE_WINDOW_KEY)?.value;
  if (!Array.isArray(carried) || !carried.every((t) => typeof t === 'number' && Number.isFinite(t))) return [];
  return (carried as number[]).slice(-RATE_WINDOW_MAX);
}

/**
 * One binding's sweep over a hop: read through the window the call carried, and answered in the wire's
 * shape. What would be the in-process `report`'s failure throws instead, so the call answers it as its
 * own failure, with the status and origin the read failed with.
 */
async function sweepOneOverHop(
  req: Extract<ConnectorScriptCallRequest, { role: 'sweep-connection' }>,
  fetch: FetchLike,
  options: PlanimaReadOptions,
): Promise<{
  result: { scopes: { scopeId: string; land: PlanimaPlanPage[]; state: { key: string; value: unknown }[] }[]; more: boolean };
  window: number[];
  before: Record<string, unknown>;
}> {
  const b = req.bindings[0]!;
  const parsed = planimaBindingOptions.safeParse(b.options);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`its binding's options do not read as Planima's: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
  }
  const rows = new Map(req.state.map((e) => [e.key, e.value]));
  const binding = planimaBindingFromCall(req.connection, b, parsed.data, rows.get(bindingKey(b.scopeId)));
  const rateWindow = carriedWindow(req);
  const read = await readPlanimaScope({ connection: req.connection, secret: req.connection.secret, fetch }, binding, {
    ...options,
    rateWindow,
    pass: { row: rows.get(walkKey(b.scopeId)), spent: passClock(options), maxPages: CONNECTOR_CONNECTION_SWEEP_MAX_LANDS },
  });
  if (read.error !== undefined) throw read.error;
  if (read.land.length > CONNECTOR_CONNECTION_SWEEP_MAX_LANDS) {
    throw new Error(
      `one facility of scope ${b.scopeId} is ${read.land.length} pages, and a call over a hop answers at most ${CONNECTOR_CONNECTION_SWEEP_MAX_LANDS}; nothing of it was landed`,
    );
  }
  const state = Object.entries(read.state).map(([key, value]) => ({ key, value }));
  const scopes = read.sync.changed || state.length > 0 ? [{ scopeId: b.scopeId, land: read.land, state }] : [];
  return { result: { scopes, more: read.unfinished !== undefined }, window: rateWindow.slice(-RATE_WINDOW_MAX), before: read.before ?? {} };
}

/**
 * What one scope's sync was, read back off the pages a hop's answer landed (the wire carries no
 * `report`): the plan's hash, its window, and how many facilities, actions and pages this answer held.
 * `null` for an answer that did not land the plan's last page: that sync is not done.
 */
export function planimaSyncOfPages(scopeId: string, land: readonly PlanimaPlanPage[]): PlanimaSyncResult | null {
  const first = land[0];
  if (!first || !land.at(-1)!.final) return null;
  return {
    scopeId,
    changed: true,
    syncId: first.syncId,
    window: first.window,
    facilities: land.filter((p) => p.facilityHead).length,
    actions: land.reduce((n, p) => n + p.actions.length, 0),
    pages: land.length,
  };
}
