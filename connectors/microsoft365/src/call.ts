import {
  CONNECTOR_CALL_MAX_USES,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import {
  ConnectorRefusal,
  deadlineFetch,
  isConnectorRefusal,
  settleConnectionUse,
  type ConnectionContext,
  type FetchLike,
} from '@substrat-run/kernel';
import { MICROSOFT365_PROVIDER, recordedMicrosoft365, type Microsoft365Delivery, type Microsoft365Options, type Microsoft365Use } from './connection.js';
import { microsoft365FilesConnector, resolveMicrosoft365Folder } from './files.js';
import { probeMicrosoft365Connection, probeMicrosoft365Secret } from './index.js';

/**
 * Microsoft 365 over the one call contract (D-73: `connectorScriptCallRequest` →
 * `connectorCallResponse`, #3377), shaped as Scrive's `runScriveCall`.
 *
 * The control plane calls {@link runMicrosoft365Call} in its own process for the roles the contract
 * has and this connector serves:
 *
 * - `probe-candidate`: a credential not stored yet. Nothing is recorded.
 * - `probe`: the stored connection's. Its mail-verified rows arrive as the call's `state` (a read: a
 *   probe writes none). Each call of the sign-in and the site read is answered as a use; a successor
 *   certificate's check goes through the unrecorded `fetch`, because "not uploaded yet" is the
 *   expected state of a rotation, not a failure of the connection.
 * - `bind`: a channel folder's drive path (`options.folder`), resolved in the connection's site to its
 *   drive and item id, answered as the binding's options (`resolveMicrosoft365Folder`), against the
 *   hosts the call's `config` names (#3377). It writes
 *   nothing: the platform's bind door records the binding at its key. Each Graph call is a use, and
 *   the sign-in one use, by the attempt that decided it. In process the caller hands `recordUse`, and
 *   each use is recorded as it settles, so a bind that is refused keeps the uses it made; without it
 *   the uses are the answer's.
 * - `dispatch`: the channel-folder write (`microsoft365.files-requested`). It needs two things no hop
 *   carries, so the in-process caller hands them beside the request, and a dispatch without them is
 *   refused: the connection's state, live (the write ledger is read again after it is written), and
 *   the delivered event's attachments as streams, which go on to SharePoint as they are read.
 *
 * The sweep and sending mail are no role of the contract: each is handed one opened connection
 * (`Microsoft365Opened`) or its door instead.
 */

/** Each provider call of a probe is bounded, as a person is waiting on the form. */
const PROBE_TIMEOUT_MS = 15_000;
const ERROR_MAX = 600;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/** The configuration a call carries: the host overrides of a test deployment pointed at a stub. */
export function microsoft365CallConfig(options: { loginBase?: string; graphBase?: string }): Record<string, string> {
  return { ...(options.loginBase ? { loginBase: options.loginBase } : {}), ...(options.graphBase ? { graphBase: options.graphBase } : {}) };
}

function optionsOf(config: Record<string, string> | undefined): Pick<Microsoft365Options, 'loginBase' | 'graphBase'> {
  const { loginBase, graphBase, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown Microsoft 365 configuration: ${unknown.join(', ')}`);
  return { ...(loginBase ? { loginBase } : {}), ...(graphBase ? { graphBase } : {}) };
}

export interface Microsoft365CallDeps {
  /** The egress. A probe collects each deciding call of it as a use; a dispatch's is the drain's, recorded already. */
  fetch: FetchLike;
  /**
   * Options a call's configuration does not carry: a test's clock. Every call the control plane makes,
   * the write's dispatch included, carries its host overrides in its own `config` (#3377), which wins
   * over anything handed here.
   */
  options?: Omit<Microsoft365Options, 'fetch'>;
  /** In process only: this connection's state, read and written as a dispatch runs. */
  state?: ConnectionContext['state'];
  /**
   * In process only: record a `bind` call's uses as each settles, rather than answer them, so a bind
   * that throws (`rethrow`) keeps the uses it made. A call handed this answers none.
   */
  recordUse?: (use: Microsoft365Use) => Promise<void>;
  /** In process only: the delivered event's attachments, as streams. */
  delivery?: Pick<Microsoft365Delivery, 'openAttachmentStream'>;
  /** Throw what the connector threw: the drain reads a dispatch's status and code off the error. */
  rethrow?: boolean;
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here) throws, and the caller reports it as its own failure. A call that
 * ran answers the contract's response: a probe's verdict is its `result`.
 */
export async function runMicrosoft365Call(body: unknown, deps: Microsoft365CallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    throw new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim());
  }
  const req = parsed.data;
  if (req.provider !== MICROSOFT365_PROVIDER) throw new Error(`this connector serves ${MICROSOFT365_PROVIDER}, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', 'bind', ...(deps.state && deps.delivery ? ['dispatch'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options: Microsoft365Options = {
    ...deps.options,
    ...('config' in req && req.config !== undefined ? optionsOf(req.config) : {}),
    fetch: deps.fetch,
  };

  const uses: ConnectionUseOutcomeWire[] = [];
  try {
    const result = await runRole(req, options, deps, uses);
    return { ok: true, result, state: [], uses };
  } catch (e) {
    if (deps.rethrow) throw e;
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses };
  }
}

/** A use answered in the call's response: at most the contract's count, its error clipped to the wire's. */
function answering(uses: ConnectionUseOutcomeWire[]): (use: Microsoft365Use) => Promise<void> {
  return async (use) => {
    if (uses.length < CONNECTOR_CALL_MAX_USES) uses.push(use.ok ? use : { ...use, error: use.error.slice(0, ERROR_MAX) });
  };
}

/** The fetch a call's own provider requests go through: bounded, and each one a use as it settles. */
function collecting(fetch: FetchLike, record: (use: Microsoft365Use) => Promise<void>): FetchLike {
  const bounded = deadlineFetch(fetch, PROBE_TIMEOUT_MS);
  return async (input, init) => {
    const started = Date.now();
    const settle = (settled: Parameters<typeof settleConnectionUse>[2]) =>
      record(settleConnectionUse(MICROSOFT365_PROVIDER, Math.max(0, Date.now() - started), settled));
    try {
      const response = await bounded(input, init);
      await settle({ response });
      return response;
    } catch (error) {
      await settle({ error });
      throw error;
    }
  };
}

/** A probe's state: the rows the call carried in, read only. */
function snapshot(entries: readonly { key: string; value: unknown }[]): Pick<ConnectionContext['state'], 'list'> {
  return { list: async (prefix = '') => entries.filter((e) => e.key.startsWith(prefix)).map(({ key, value }) => ({ key, value })) };
}

async function runRole(req: ConnectorScriptCallRequest, options: Microsoft365Options, deps: Microsoft365CallDeps, uses: ConnectionUseOutcomeWire[]): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeMicrosoft365Secret(req.secret, options);
  if (req.role === 'probe') {
    return probeMicrosoft365Connection({ secret: req.connection.secret, fetch: collecting(deps.fetch, answering(uses)), state: snapshot(req.state) }, options);
  }
  if (req.role === 'bind') {
    const folder = req.options.folder;
    if (typeof folder !== 'string' || !folder) throw new ConnectorRefusal('a Microsoft 365 binding names the channel folder');
    const recordUse = deps.recordUse ?? answering(uses);
    const { secret, ...connection } = req.connection;
    const conn = recordedMicrosoft365({
      connection,
      secret,
      fetch: collecting(deps.fetch, recordUse),
      unrecordedFetch: deadlineFetch(deps.fetch, PROBE_TIMEOUT_MS),
      recordUse,
    });
    return { options: await resolveMicrosoft365Folder(conn, folder, options) };
  }
  if (req.role !== 'dispatch' || !deps.state || !deps.delivery) throw new ConnectorRefusal(`${req.role} is not served by the Microsoft 365 connector`);
  const { secret, ...connection } = req.connection;
  const ctx: Microsoft365Delivery = {
    connection,
    secret,
    fetch: deps.fetch,
    state: deps.state,
    scopeId: req.scopeId,
    openAttachmentStream: deps.delivery.openAttachmentStream,
  };
  await microsoft365FilesConnector(options)(ctx, req.event);
  return null;
}
