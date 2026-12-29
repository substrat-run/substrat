import {
  CONNECTOR_CALL_MAX_USES,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  z,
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
  type OutboundMail,
} from '@substrat-run/kernel';
import {
  MICROSOFT365_PROVIDER,
  recordedMicrosoft365,
  type Microsoft365ConnectionDoor,
  type Microsoft365Delivery,
  type Microsoft365Opened,
  type Microsoft365Options,
  type Microsoft365Use,
} from './connection.js';
import { microsoft365FilesConnector, microsoft365SweptBinding, resolveMicrosoft365Folder, syncMicrosoft365Scope, type Microsoft365SyncResult } from './files.js';
import { prepareMicrosoft365, probeMicrosoft365Connection, probeMicrosoft365Secret, sendMicrosoft365Message } from './index.js';
import { Microsoft365CertificateRefusal } from './supplied.js';

/**
 * Microsoft 365 over the one call contract (D-73: `connectorScriptCallRequest` →
 * `connectorCallResponse`, #3377), shaped as Scrive's `runScriveCall`.
 *
 * The control plane calls {@link runMicrosoft365Call} in its own process for the roles the contract
 * has and this connector serves:
 *
 * - `prepare` (contracts' `connectorPrepareCall`): what a person entered, and the credential the connection
 *   holds, finished before it is checked and stored: the connection's keypair, made, kept or rotated
 *   ({@link prepareMicrosoft365}). It signs in only to ask whether a waiting successor certificate is
 *   uploaded, against the hosts the call's `config` names, and records no use. A credential it will not
 *   store is the call's `result`, a `refusal`; a prepared one carries the date it ends (`expiresAt`).
 *   Its answer holds a private key, so the call is made in the control plane's process alone.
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
 * - `sweep`: one bound scope's channel-folder sync (#3377), the connection opened by the platform where
 *   that scope's binding says it lives (`microsoft365ScopeBinding`), against the hosts the call's
 *   `config` names. It reads the drive's change feed and lands each change through the binding's
 *   operation, uploading bytes as attachments, so in process the caller hands what no hop carries beside
 *   it: the connection's state live (the binding's cursor is written after every landed page), the
 *   call's scope and its attachments as the connection, and the unrecorded egress with the use recorder
 *   (a sign-in is one use, by the attempt that decided it). A sweep without them is refused. Every use is
 *   recorded as it settles, so none is answered; the answer is `{ landed, more, sync }`.
 *
 * - `send`: one message sent as the connection (#3377), which the platform's email relay chose as the
 *   one that may send as the message's `from`. The message rides in the call, each attachment named by
 *   its file and size; in process the caller hands beside it what no hop carries: the attachments'
 *   bytes, in the order the message names them, the connection's state live (the `from` is recorded as
 *   verified once the message is with Microsoft) and the use recorder (a sign-in is one use, by the
 *   attempt that decided it). A send without them is refused. What Graph refused is answered with its
 *   `status` and a throttle's wait (`retryAfterSeconds`), which the relay retries or refuses on; the
 *   answer is the kernel's `MailSendResult` (`connectorSendResult`).
 *
 * A call that ran and failed, in any role, is answered (`ok: false`) with what the platform reads off
 * a throw (`connectorCallFailureOf`): the status, who refused, and a throttle's wait. It is never
 * thrown: no hop can carry a throw, and the control plane rebuilds the answer as the error it reads.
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
   * Options a call's configuration does not carry: a test's clock, and a test's page and check budgets
   * of one sync. Every call the control plane makes, the write's dispatch and the sweep included, carries
   * its host overrides in its own `config` (#3377), which wins over anything handed here.
   */
  options?: Omit<Microsoft365Options, 'fetch'> & { maxPages?: number; maxVerify?: number };
  /** In process only: this connection's state, read and written as a dispatch or a sweep runs. */
  state?: ConnectionContext['state'];
  /** In process only: a sweep's egress NOT recorded, beside `recordUse`, so a sign-in is one use by its deciding attempt. */
  unrecordedFetch?: FetchLike;
  /** In process only: a sweep's scope, as the connection. Asked for any other scope, the call refuses. */
  scope?: Microsoft365Opened['scope'];
  /** In process only: that scope's attachments, as the connection. */
  attachments?: Microsoft365Opened['attachments'];
  /**
   * In process only: record a call's uses as each settles, rather than answer them, so the uses of a
   * call that fails are recorded too. A call handed this answers none.
   */
  recordUse?: (use: Microsoft365Use) => Promise<void>;
  /** In process only: a send's attachments, as bytes, in the order its message names them. */
  mailAttachments?: readonly Uint8Array[];
  /** In process only: the delivered event's attachments, as streams. */
  delivery?: Pick<Microsoft365Delivery, 'openAttachmentStream'>;
}

/** The name on a certificate the platform generates, as Entra shows it. */
export const MICROSOFT365_CERTIFICATE_NAME = 'Substrat';

/**
 * The contract's `prepare` call (`connectorPrepareCall` in contracts), as this connector reads it. Its
 * own copy because the role is newer than this connector's peer floor; as strict as the contract's.
 */
const prepareCall = z
  .object({
    role: z.literal('prepare'),
    provider: z.literal(MICROSOFT365_PROVIDER),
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
async function runPrepare(body: object, deps: Microsoft365CallDeps): Promise<ConnectorCallResponse> {
  const { provider } = body as { provider?: unknown };
  if (typeof provider === 'string' && provider !== MICROSOFT365_PROVIDER) throw new Error(`this connector serves ${MICROSOFT365_PROVIDER}, not ${provider}`);
  const parsed = prepareCall.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const { candidate, previous, config } = parsed.data;
  const options = { ...deps.options, ...optionsOf(config), fetch: deps.fetch, commonName: MICROSOFT365_CERTIFICATE_NAME };
  try {
    return { ok: true, result: await prepareMicrosoft365(options)(candidate, previous), state: [], uses: [] };
  } catch (e) {
    if (e instanceof Microsoft365CertificateRefusal) return { ok: true, result: { refusal: { status: e.status, error: message(e) } }, state: [], uses: [] };
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses: [], ...connectorCallFailureOf(e) };
  }
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here) throws, and the caller reports it as its own failure. A call that
 * ran answers the contract's response: a probe's verdict is its `result`.
 */
export async function runMicrosoft365Call(body: unknown, deps: Microsoft365CallDeps): Promise<ConnectorCallResponse> {
  if (typeof body === 'object' && body !== null && (body as { role?: unknown }).role === 'prepare') return runPrepare(body, deps);
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) throw notACall(parsed.error);
  const req = parsed.data;
  if (req.provider !== MICROSOFT365_PROVIDER) throw new Error(`this connector serves ${MICROSOFT365_PROVIDER}, not ${req.provider}`);
  const served = [
    'probe-candidate',
    'probe',
    'bind',
    ...(deps.state && deps.delivery ? ['dispatch'] : []),
    ...(sweepDeps(deps) ? ['sweep'] : []),
    ...(deps.state && deps.mailAttachments ? ['send'] : []),
  ];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options: SweepOptions = {
    ...deps.options,
    ...('config' in req && req.config !== undefined ? optionsOf(req.config) : {}),
    fetch: deps.fetch,
  };

  const uses: ConnectionUseOutcomeWire[] = [];
  try {
    const result = await runRole(req, options, deps, uses);
    return { ok: true, result, state: [], uses };
  } catch (e) {
    return { ok: false, refused: isConnectorRefusal(e), error: message(e), uses, ...connectorCallFailureOf(e) };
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

/** The connection a call carries, as every role at this package's peer floor names it. */
type CallConnection = Extract<ConnectorScriptCallRequest, { role: 'probe' }>['connection'];

/** The half of the contract's `send` call Microsoft 365 reads: its message names each attachment by file and size. */
interface Microsoft365SendCall {
  connection: CallConnection;
  message: Omit<OutboundMail, 'attachments'> & { attachments: { filename: string; contentType: string; size: number }[] };
}

async function runRole(req: ConnectorScriptCallRequest, options: SweepOptions, deps: Microsoft365CallDeps, uses: ConnectionUseOutcomeWire[]): Promise<unknown> {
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
  if (req.role === 'sweep') {
    const io = sweepDeps(deps);
    if (!io) throw new ConnectorRefusal('a Microsoft 365 sweep is served in process only, handed its state and doors');
    const sync = await syncMicrosoft365Scope(sweepDoor(req, io), await microsoft365SweptBinding(io.state, req.binding.scopeId, req.binding.boundAt), options);
    return { landed: sync.changes, more: !sync.complete, sync } satisfies { landed: number; more: boolean; sync: Microsoft365SyncResult };
  }
  // Read structurally: the contracts at this package's peer floor carry no `send` role, so its type
  // cannot name one (`lint:peer-floor`), while the contracts the platform runs parsed it whole.
  const role: string = req.role;
  if (role === 'send') {
    const call = req as unknown as Microsoft365SendCall;
    if (!deps.state || !deps.mailAttachments) throw new ConnectorRefusal('a Microsoft 365 send is served in process only, handed its state and its attachments');
    const bytes = deps.mailAttachments;
    const named = call.message.attachments;
    if (named.length !== bytes.length || named.some((a, i) => a.size !== bytes[i]?.byteLength)) {
      throw new Error('the attachments handed beside this send are not the ones its message names');
    }
    const recordUse = deps.recordUse ?? answering(uses);
    const { secret, ...connection } = call.connection;
    return sendMicrosoft365Message(
      { connection, secret, fetch: collecting(deps.fetch, recordUse), unrecordedFetch: deadlineFetch(deps.fetch, PROBE_TIMEOUT_MS), recordUse, state: deps.state },
      { ...call.message, attachments: named.map((a, i) => ({ filename: a.filename, contentType: a.contentType, content: bytes[i]! })) },
      options,
    );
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

/** A call's options: the configuration over what is handed beside it, and a test's budgets of one sync. */
type SweepOptions = Microsoft365Options & { maxPages?: number; maxVerify?: number };

type SweepIo = Required<Pick<Microsoft365CallDeps, 'state' | 'unrecordedFetch' | 'recordUse' | 'scope' | 'attachments'>> & { fetch: FetchLike };

/** What a sweep is handed beside the call, all of it, or nothing: a sweep without its doors is not served. */
function sweepDeps(deps: Microsoft365CallDeps): SweepIo | null {
  const { fetch, state, unrecordedFetch, recordUse, scope, attachments } = deps;
  return state && unrecordedFetch && recordUse && scope && attachments ? { fetch, state, unrecordedFetch, recordUse, scope, attachments } : null;
}

/**
 * The door a `sweep` syncs through: the connection the call carries, opened by the platform where the
 * call's binding says it lives, with the doors handed in beside it. It opens for the call's one scope
 * alone, and its doors reach that scope alone: a binding naming another tenant, app or scope than the
 * call's is refused rather than read through it.
 */
function sweepDoor(req: Extract<ConnectorScriptCallRequest, { role: 'sweep' }>, io: SweepIo): Microsoft365ConnectionDoor {
  const { secret, ...connection } = req.connection;
  const scopeId = req.binding.scopeId;
  const held = (asked: string) => {
    if (asked !== scopeId) throw new ConnectorRefusal(`this sweep was opened for scope ${scopeId}, not ${asked}`);
  };
  const opened: Microsoft365Opened = {
    connection,
    secret,
    fetch: io.fetch,
    unrecordedFetch: io.unrecordedFetch,
    recordUse: io.recordUse,
    state: io.state,
    scope: async (asked) => (held(asked), io.scope(asked)),
    attachments: async (asked) => (held(asked), io.attachments(asked)),
  };
  return {
    connectionId: connection.id,
    state: io.state,
    open: async (at) => {
      if (at.tenantId !== connection.tenantId || at.vertical !== connection.vertical || (at.scopeId ?? scopeId) !== scopeId) {
        throw new Error(`the binding of scope ${scopeId} no longer names the connection this sweep was opened for; the next sweep reads it again`);
      }
      return opened;
    },
  };
}
