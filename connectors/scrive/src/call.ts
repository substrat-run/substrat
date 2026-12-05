import {
  CONNECTOR_CALL_MAX_USES,
  connectorScriptCallRequest,
  errorCodeOf,
  type ConnectionActivitySource,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
  type ErrorCode,
  type PlatformRequestFailureOrigin,
} from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, settleConnectionUse, type ConnectionContext, type FetchLike } from '@substrat-run/kernel';
import type { ScriveAttachmentDoor, ScriveDeliveryContext, ScriveScopeDoor } from './connection.js';
import {
  probeScriveConnection,
  probeScriveSecret,
  reconcileScriveRecord,
  scriveConnectionActivity,
  scriveConnector,
  type ScriveConnectorOptions,
} from './index.js';

/**
 * Scrive over the one call contract (D-73: `connectorScriptCallRequest` → `connectorCallResponse`,
 * #3377).
 *
 * The control plane calls {@link runScriveCall} in its own process for the roles the contract has
 * and Scrive serves: `probe-candidate`, `probe`, `activity`, `dispatch` and `reconcile`. Everything a probe needs
 * arrives in the call: the credential and the deployment's configuration (`config.baseUrl`). An
 * `activity` read (the console asking Scrive's own archive, or its current state joined onto the
 * ledger) is a probe's call plus the ledger, which the in-process caller hands beside it, live: a
 * row carries its callback's capability token, which no call carries. A dispatch needs three things
 * no hop carries yet, so the in-process caller hands them beside the request, and a call without
 * them is refused rather than run half-equipped:
 *
 * - **the connection's state, live** (`state`): the dispatch ledger is read again after it is
 *   written, so a withdrawal delivered mid-send is still seen; a snapshot would lose it;
 * - **the sealed-cell opener** (`delivery.unseal`): a party's address is sealed to this connection,
 *   and its private key does not leave the platform;
 * - **the delivered entity's attachment stream** (`delivery.openAttachmentStream`): the bytes the
 *   vertical bound go on to Scrive as they are read, never held.
 *
 * The ledger read with no provider in it is no call: the console's plain view of the ledger is a
 * projection the platform makes in process (`scriveConnectionActivity` handed no connection), as
 * every other connector's activity is, so it still answers when the credential cannot be opened.
 *
 * The return path (the sweep, a callback, an explicit reconcile) is the contract's `reconcile` role,
 * one call per dispatch ledger row: the platform opens the connection where the row says and carries
 * its credential, the row's instance (`record`), its scope and `config.baseUrl` in the call. The row
 * lands where it says rather than through a binding, through an operation and the attachment store,
 * reading each landing's refusal, so the in-process caller hands beside the call what no hop carries:
 * the ledger, live (a row holds its callback's capability token), and doors into the call's one scope
 * (`landing`). A reconcile without them is refused. What decides WHICH rows to reconcile (the sweep's
 * walk, the callback's token check) reads the ledger alone and opens nothing (`ScriveReturnDoor`).
 *
 * A call that failed answers `ok: false` with what the drain decides from (#3377): the HTTP status,
 * who refused (#841) and the taxonomy code of a refusal that was the platform's
 * ({@link scriveFailureOf}), so the control plane rebuilds the answer as the error the drain reads
 * (`ConnectorCallFailed`) instead of having the throw handed back. A `reconcile` alone still throws
 * when its in-process caller asks (`rethrow`): the return path's sweep steps over a record's failure
 * and its callback answers one as a 5xx, both off the thrown error.
 *
 * The server is this package's own rather than the kernel's, because a connector compiles against
 * the oldest kernel its peer range admits (`lint:peer-floor`), and that kernel has none.
 */

const ERROR_MAX = 600;

/** What a call answers: the contract's response, or a refusal of the call itself. */
export type ScriveCallAnswer = { status: 200; body: ConnectorCallResponse } | { status: 400; body: { error: string } };

/** The configuration a probe call carries, from the control plane's own options. */
export function scriveCallConfig(options: { baseUrl: string }): Record<string, string> {
  return { baseUrl: options.baseUrl };
}

/** The doors a reconcile is handed in process, into the call's one scope: see {@link runScriveCall}. */
export interface ScriveCallLanding {
  scope(): Promise<ScriveScopeDoor>;
  attachments(): Promise<ScriveAttachmentDoor>;
}

/** The doors a dispatch is handed in process: see {@link runScriveCall}. */
export interface ScriveCallDelivery {
  unseal: ScriveDeliveryContext['unseal'];
  openAttachmentStream: ScriveDeliveryContext['openAttachmentStream'];
}

export interface ScriveCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /**
   * The dispatch's options. Built by the caller per call, because `callbackUrl` is a function of the
   * deployment's own origin and a missing provider base must fail this call, not every other.
   */
  options?: ScriveConnectorOptions;
  /**
   * In process only: this connection's state, read and written as the call runs. An `activity` read
   * is served only with it, and a dispatch only with it and `delivery`.
   */
  state?: ConnectionContext['state'];
  /** In process only: the delivery's own doors. */
  delivery?: ScriveCallDelivery;
  /** In process only: a reconcile's doors into the one scope the call names. Served only with `state`. */
  landing?: ScriveCallLanding;
  /**
   * In process only: a reconcile keeps a sealed file held as too large held while the document is
   * unchanged (a passive pass). No platform caller asks it; the contract carries no such switch.
   */
  honourHeld?: boolean;
  /**
   * In process only, and for a `reconcile` alone: throw what the connector threw instead of answering
   * `ok: false`. The return path's callers read the throw (a sweep steps over the record, a callback
   * answers a 5xx). Every other role answers its failure, carrying its status and who refused, and
   * ignores this.
   */
  rethrow?: boolean;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, ERROR_MAX) || 'the connector call failed';

/**
 * What a failed call says beside its message (#3377): the status, who refused (#841), and the
 * taxonomy code of a refusal that was the platform's. The drain decides a dispatch's terminality
 * and attribution from exactly these, so a call answers them rather than throwing.
 *
 * Read by the rules the drain reads a throw by (control-plane-api's `attributeFailure`), so the
 * answer settles as the throw would have: a `ControlPlaneError` (the vertical refusing a delivery
 * door, the #841 case) or a taxonomy code is the platform's, a bare status is the provider's
 * (`ScriveApiError`), anything else is `unknown`. Only an HTTP status is carried: a transport
 * failure's status 0 was never terminal either.
 *
 * Declared here rather than read off the contract's type, because the oldest contracts this
 * connector compiles against (`lint:peer-floor`) predates the fields; Bolagsverket's and
 * WooCommerce's are the same rule.
 */
export function scriveFailureOf(e: unknown): { status?: number; origin: PlatformRequestFailureOrigin; code?: ErrorCode } {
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
 * Serve one call. A call the contract does not admit (malformed, another provider, a role Scrive does
 * not serve here, no provider base) is a 400 the platform reports as its own failure, never as the
 * tenant's credential being refused. A call that ran answers 200: a probe's verdict is its result,
 * and a call that failed is `ok: false`, carrying its status and who refused (or, for a `reconcile`
 * with `rethrow`, its error thrown).
 */
export async function runScriveCall(body: unknown, deps: ScriveCallDeps): Promise<ScriveCallAnswer> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== 'scrive') return { status: 400, body: { error: `this connector serves scrive, not ${req.provider}` } };
  const served = [
    'probe',
    'probe-candidate',
    ...(deps.state ? ['activity'] : []),
    ...(deps.state && deps.delivery ? ['dispatch'] : []),
    ...(deps.state && deps.landing ? ['reconcile'] : []),
  ];
  if (!served.includes(req.role)) {
    return { status: 400, body: { error: `${req.role} is not served by the scrive connector here; it serves ${served.join(', ')}` } };
  }
  const baseUrl = ('config' in req ? req.config?.baseUrl : undefined) ?? deps.options?.baseUrl;
  if (!baseUrl) return { status: 400, body: { error: 'a scrive call names its provider base (config.baseUrl), and this one names none' } };

  const uses: ConnectionUseOutcomeWire[] = [];
  const fetch: FetchLike = async (input, init) => {
    const started = Date.now();
    const record = (settled: Parameters<typeof settleConnectionUse>[2]) => {
      const use = settleConnectionUse('scrive', Math.max(0, Date.now() - started), settled);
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
    const result = await runRole(req, baseUrl, fetch, deps);
    // A probe and an activity read write no state; a dispatch and a reconcile write the ledger through the live door they were handed.
    return { status: 200, body: { ok: true, result, state: [], uses } };
  } catch (e) {
    // Read structurally: the contracts at this package's peer floor carry no `reconcile` role.
    const role: string = req.role;
    if (deps.rethrow && role === 'reconcile') throw e;
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error: message(e), uses, ...scriveFailureOf(e) } };
  }
}

/** The connection a call carries, as every role at this package's peer floor names it. */
type CallConnection = Extract<ConnectorScriptCallRequest, { role: 'probe' }>['connection'];

/** The half of the contract's `reconcile` call Scrive reads. */
interface ScriveReconcileCall {
  connection: CallConnection;
  scopeId: string;
  record: string;
}

/** The half of the contract's `activity` call Scrive reads. */
interface ScriveActivityCall {
  connection: { secret: Record<string, string> };
  source: ConnectionActivitySource;
  live: boolean;
}

async function runRole(req: ConnectorScriptCallRequest, baseUrl: string, fetch: FetchLike, deps: ScriveCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeScriveSecret(req.secret, { fetch, baseUrl });
  if (req.role === 'probe') return probeScriveConnection({ secret: req.connection.secret, fetch }, { baseUrl });
  // Read structurally: the contracts at this package's peer floor carry no `activity` role, so its
  // type cannot name one (`lint:peer-floor`), while the contracts the platform runs parsed it whole.
  const role: string = req.role;
  if (role === 'activity') {
    const call = req as unknown as ScriveActivityCall;
    if (!deps.state) throw new ConnectorRefusal('activity is not served by the scrive connector without its ledger');
    return scriveConnectionActivity(
      { state: deps.state, connection: { secret: call.connection.secret, fetch } },
      { baseUrl, live: call.live, source: call.source },
    );
  }
  if (role === 'reconcile') {
    const call = req as unknown as ScriveReconcileCall;
    if (!deps.state || !deps.landing) throw new ConnectorRefusal('reconcile is not served by the scrive connector without its ledger and the scope’s doors');
    const { secret, ...connection } = call.connection;
    return reconcileScriveRecord(
      { connection, secret, fetch, state: deps.state, scopeId: call.scopeId, scope: deps.landing.scope, attachments: deps.landing.attachments },
      call.record,
      { baseUrl, ...(deps.honourHeld ? { honourHeld: true } : {}) },
    );
  }
  if (req.role !== 'dispatch' || !deps.state || !deps.delivery) throw new ConnectorRefusal(`${req.role} is not served by the scrive connector`);
  const { secret, ...connection } = req.connection;
  const ctx: ScriveDeliveryContext = {
    connection,
    secret,
    fetch,
    state: deps.state,
    scopeId: req.scopeId,
    unseal: deps.delivery.unseal,
    openAttachmentStream: deps.delivery.openAttachmentStream,
  };
  await scriveConnector({ ...deps.options, baseUrl })(ctx, req.event);
  return null;
}

/**
 * What the platform's return door (`firstPartyReturnDoor` in `@substrat-run/control-plane-api`) makes a
 * `reconcile` call through, in process (#3377): the configuration the call carries, read per call so a
 * missing provider base fails that call alone, and the call served by {@link runScriveCall} with the
 * ledger and the call's one scope's doors handed beside it. A call the connector does not admit throws.
 */
export function scriveReturnCalls(options: { baseUrl: string | (() => string); honourHeld?: boolean }): {
  config(): Record<string, string>;
  serve(
    request: unknown,
    io: { fetch: FetchLike; state: ConnectionContext['state']; scope(): Promise<ScriveScopeDoor>; attachments(): Promise<ScriveAttachmentDoor>; rethrow?: boolean },
  ): Promise<ConnectorCallResponse>;
} {
  const baseUrl = () => (typeof options.baseUrl === 'string' ? options.baseUrl : options.baseUrl());
  return {
    config: () => scriveCallConfig({ baseUrl: baseUrl() }),
    serve: async (request, io) => {
      const answer = await runScriveCall(request, {
        fetch: io.fetch,
        state: io.state,
        landing: { scope: io.scope, attachments: io.attachments },
        ...(io.rethrow ? { rethrow: true } : {}),
        ...(options.honourHeld ? { honourHeld: true } : {}),
      });
      if (answer.status !== 200) throw new Error(answer.body.error);
      return answer.body;
    },
  };
}
