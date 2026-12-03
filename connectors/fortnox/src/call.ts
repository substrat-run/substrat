import { connectorScriptCallRequest, type ConnectorCallResponse, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import type { FortnoxConnectionDoor, FortnoxConnectionState, FortnoxOpened } from './connection.js';
import { fortnoxConsentWrite } from './consent.js';
import { fortnoxScopePollOf, probeFortnoxConnection, probeFortnoxSecret, sweepFortnoxLedger, type FortnoxPassOptions, type FortnoxSweepPass } from './index.js';

/**
 * Fortnox over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377), for the roles the control plane calls it through: `probe-candidate`, `probe` and `sweep`.
 * A probe is handed the credential and a `fetch`; for a stored connection the platform opens the
 * company the row is keyed on (#2316) and the scope that owns it (#3410), and records each call made
 * through that `fetch` as a use of the connection.
 *
 * A stored connection's probe answers one write of the connection's state when Fortnox named the
 * consent's scopes: what the consent covers, which a console reads back as "needs re-consent"
 * (#2422). The platform writes it once the probe answered.
 *
 * A `sweep` is a poll of one scope on request (#2672): the binding the call carries, opened by the
 * platform where that binding says the connection lives, polled under the deployment's
 * configuration the call carries (`config`: the provider hosts and the consent it is held to, read
 * by {@link fortnoxCallOptionsOf}). It lands page by page, reads what each landing asks for, writes
 * back through the vertical's operations and uploads invoice files, none of which a hop carries, so
 * it is served in process only: the caller hands in the connection's state (live: the poll's lease
 * and cursors) and doors into its scopes and their attachments, and without them a sweep is
 * refused. Its `result` is a `connectorSweepResult` (`landed`, `more`) with the poll's own answer
 * beside it (`poll`) and the scope's part of a pass (`swept`, a `FortnoxSweepResult`).
 *
 * The scheduled sweep of every binding is the same role, one `sweep` call per bound scope. Every
 * binding on a connection reads the same company, so a pass spends one budget of invoice details and
 * one rate window across them: the caller hands the same pass (`pass`) beside each call of it, in
 * process only, and the calls together spend what one pass spent.
 *
 * Fortnox has no dispatch: nothing in a scope asks it for anything. Its bindings are no role of the
 * contract (a bind asks Fortnox nothing) and are handed one connection's binding door in process.
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

/** Each provider call of a probe is bounded by this: a person is waiting on the form. */
export const FORTNOX_PROBE_TIMEOUT_MS = 15_000;
/** Each provider call of a sweep or a poll is bounded by this, the drain's. */
export const FORTNOX_SWEEP_TIMEOUT_MS = 30_000;

export interface FortnoxCallDeps {
  /** The fetch Fortnox is called through; for a stored connection, the platform records each call made through it. */
  fetch: FetchLike;
  /**
   * The configuration for a call that carries none: host overrides and the consent the deployment
   * asks for. A call's own `config` wins over it.
   */
  options?: Omit<FortnoxPassOptions, 'sleep' | 'rateWindow'>;
  /** In process only: the connection's state, read and written as a `sweep` runs. */
  state?: FortnoxConnectionState;
  /** In process only: a `sweep`'s door into a scope of the connection, as the connection. */
  scope?: FortnoxOpened['scope'];
  /** In process only: a `sweep`'s door into that scope's attachments, as the connection. */
  attachments?: FortnoxOpened['attachments'];
  /**
   * In process only: the pass a `sweep` is one part of (the scheduled sweep of every binding), whose
   * budget and rate window it spends from, shared with the pass's other calls. Absent, a `sweep` is
   * a pass of its own, as a poll on request is.
   */
  pass?: FortnoxSweepPass;
  /** Throw what the connector threw instead of answering `ok: false`. */
  rethrow?: boolean;
}

const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * The configuration a call carries, from the options a deployment holds: the host overrides, and
 * the consent set joined by spaces. What {@link fortnoxCallOptionsOf} reads back.
 */
export function fortnoxCallConfig(options: { apiBase?: string; oauthBase?: string; consentScopes?: readonly string[] }): Record<string, string> {
  return {
    ...(options.apiBase ? { apiBase: options.apiBase } : {}),
    ...(options.oauthBase ? { oauthBase: options.oauthBase } : {}),
    ...(options.consentScopes && options.consentScopes.length > 0 ? { consentScopes: options.consentScopes.join(' ') } : {}),
  };
}

/**
 * A call's `config`, read: `apiBase` and `oauthBase` override the provider hosts, and `consentScopes`
 * (comma or space separated) is the set a consent is held to. Anything else is refused.
 */
export function fortnoxCallOptionsOf(config: Record<string, string> | undefined): NonNullable<FortnoxCallDeps['options']> {
  const { apiBase, oauthBase, consentScopes, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Fortnox configuration: ${unknown.join(', ')}`);
  const scopes = (consentScopes ?? '').split(/[\s,]+/).filter(Boolean);
  return {
    ...(apiBase ? { apiBase } : {}),
    ...(oauthBase ? { oauthBase } : {}),
    ...(scopes.length > 0 ? { consentScopes: scopes } : {}),
  };
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve) throws: the platform reports it as its own failure, never as the
 * tenant's credential being refused. A probe that ran answers its verdict.
 */
export async function runFortnoxCall(body: unknown, deps: FortnoxCallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    throw new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
  }
  const req = parsed.data;
  if (req.provider !== 'fortnox') throw new Error(`this connector serves fortnox, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', ...(deps.state && deps.scope && deps.attachments ? ['sweep'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...fortnoxCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    return await runRole(req, options, deps);
  } catch (e) {
    if (deps.rethrow) throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [] };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: NonNullable<FortnoxCallDeps['options']>, deps: FortnoxCallDeps): Promise<ConnectorCallResponse> {
  // Every call a probe makes goes through the platform's `fetch`, which records it, so none is answered again.
  if (req.role === 'probe-candidate') {
    const result = await probeFortnoxSecret(req.secret, { ...options, fetch: deps.fetch, timeoutMs: FORTNOX_PROBE_TIMEOUT_MS });
    // No connection exists yet, so there is nothing to record the consent against.
    return { ok: true, result, state: [], uses: [] };
  }
  if (req.role === 'probe') {
    const result = await probeFortnoxConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
    // A probe a person asked for is a fresh check, so it always rewrites what the console reads.
    return { ok: true, result, state: result.consent ? [fortnoxConsentWrite(result.consent)] : [], uses: [] };
  }
  if (req.role === 'sweep') {
    const swept = await sweepFortnoxLedger(sweepDoor(req, deps), {
      ...options,
      scopeId: req.binding.scopeId,
      ...(deps.pass ? { budget: deps.pass.budget, rateWindow: deps.pass.rateWindow } : {}),
    });
    const poll = fortnoxScopePollOf(swept);
    const landed = swept.synced.length + swept.invoices.reduce((n, i) => n + i.landed, 0);
    // The poll wrote its lease and cursors through the state it was handed, as it ran: none in the answer.
    return { ok: true, result: { landed, more: poll.pending, poll, swept }, state: [], uses: [] };
  }
  throw new ConnectorRefusal(`${req.role} is not served by the Fortnox connector`);
}

/**
 * The door a `sweep` polls through: the connection the call carries, opened by the platform where
 * the call's binding says it lives, with the doors handed in beside it. The pass opens it once more
 * per binding it reads, from that binding's own record; a record naming another tenant, app or
 * company than the call's connection is refused rather than read through it.
 */
function sweepDoor(req: Extract<ConnectorScriptCallRequest, { role: 'sweep' }>, deps: FortnoxCallDeps): FortnoxConnectionDoor {
  const { secret, ...connection } = req.connection;
  const opened: FortnoxOpened = { connection, secret, fetch: deps.fetch, state: deps.state!, scope: deps.scope!, attachments: deps.attachments! };
  return {
    connectionId: connection.id,
    state: deps.state!,
    open: async (at) => {
      const account = at.externalAccountRef ?? null;
      if (at.tenantId !== connection.tenantId || at.vertical !== connection.vertical || (account !== null && account !== connection.externalAccountRef)) {
        throw new Error(`the binding of scope ${req.binding.scopeId} no longer names the connection this poll was opened for; poll again`);
      }
      return opened;
    },
  };
}
