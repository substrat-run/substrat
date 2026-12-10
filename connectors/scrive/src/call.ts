import {
  CONNECTOR_CALL_MAX_USES,
  connectorCallFailureOf,
  connectorScriptCallRequest,
  type ConnectionUseOutcomeWire,
  type ConnectorCallResponse,
  type ConnectorScriptCallRequest,
} from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, settleConnectionUse, type ConnectionContext, type FetchLike } from '@substrat-run/kernel';
import { z } from 'zod';
import type { ScriveAttachmentDoor, ScriveBoundDocument, ScriveDeliveryContext, ScriveScopeDoor } from './connection.js';
import {
  probeScriveConnection,
  probeScriveSecret,
  reconcileScriveRecord,
  scriveCallState,
  scriveConnectionActivity,
  scriveCallbackPath,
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
 * ledger) is a probe's call plus the ledger.
 *
 * **The ledger travels either way** (D-73's state half, #3377). Handed it live (`deps.state`), the
 * connector reads and writes it as the call runs and answers no writes, as it always has. Handed none,
 * the ledger is the call's own `state`, the rows {@link scriveCallState} names, and every write is
 * answered in the response for the platform to apply: what a call over a hop does. The platform takes
 * a lease on the signing instance for a call that writes, so the re-read after a write that the live
 * ledger relies on (a withdrawal delivered mid-send) has nothing to find.
 *
 * A dispatch needs two more things, either handed beside the request as the delivery's doors
 * (`delivery`) or carried with it, opened by the platform (`opened`, #3377), and a call with neither is
 * refused rather than run half-equipped:
 *
 * - **the sealed contacts**: a party's address is sealed to this connection, and its private key does
 *   not leave the platform. Handed the door, the dispatch opens each cell as it reads it; carried, the
 *   platform opened the cells {@link scriveDeliveryOpens} names before the call, and the call carries
 *   each value beside the cell it came from;
 * - **the delivered entity's attachment stream**: the bytes the vertical bound go on to Scrive as they
 *   are read, never held. Carried, the call declares the attachment (`opened.attachments`) and its
 *   bytes travel beside the call, in the order declared (`attachments`), never inside it.
 *
 * A delivery that sends nothing (a redelivery, a withdrawn request) carries nothing opened, so no cell
 * is opened for a dispatch that never reads one (D-5).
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
 * doors into the call's one scope (`landing`). A reconcile without them is refused. Its ledger row
 * travels as a dispatch's does. What decides WHICH rows to reconcile (the sweep's walk, the
 * callback's token check) reads the ledger alone and opens nothing (`ScriveReturnDoor`).
 *
 * A call that failed answers `ok: false` with what the drain decides from (#3377): the HTTP status,
 * who refused (#841) and the taxonomy code and permission key of a refusal that was the platform's
 * (contracts' `connectorCallFailureOf`, read by the drain's own rules), so the control plane rebuilds the answer as the error the drain reads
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

/**
 * The configuration a call carries, from the control plane's own options: the provider base, and the
 * deployment's public origin its callbacks are addressed to (`callbackBase`), when it has one. A dispatch
 * reads both from the call (#3377), so it is answered from the call alone; without `callbackBase` its
 * document is sent poll-only, as a deployment that does not know its own origin always sent it.
 */
export function scriveCallConfig(options: { baseUrl: string; callbackBase?: string }): Record<string, string> {
  return { baseUrl: options.baseUrl, ...(options.callbackBase ? { callbackBase: options.callbackBase } : {}) };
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

/**
 * What the platform opened for a dispatch carried in the call (contracts' `connectorCallOpened`, #3377),
 * read by this package's own schema and taken off the call before the contracts' parser reads the rest:
 * a connector runs against the oldest contracts its peer range admits (`lint:peer-floor`), whose strict
 * dispatch has no such field and would refuse the whole call.
 */
const openedSchema = z.object({
  cells: z.array(z.object({ keyId: z.string(), ciphertext: z.string(), value: z.string() })),
  attachments: z.array(z.object({ id: z.string(), filename: z.string(), length: z.number().int().nonnegative() })),
});
type ScriveCallOpened = z.infer<typeof openedSchema>;

/** A call with its `opened` taken off: the rest, for the contracts' parser, and `opened` read here. */
function splitOpened(body: unknown): { rest: unknown; opened?: unknown } {
  if (body === null || typeof body !== 'object' || Array.isArray(body) || !('opened' in body)) return { rest: body };
  const { opened, ...rest } = body as Record<string, unknown>;
  return { rest, opened };
}

/** One attachment's bytes, as they travel beside a call that declares them opened. */
export type ScriveCallAttachmentBytes = ScriveBoundDocument['body']['stream'];

export interface ScriveCallDeps {
  /** The fetch the provider is called through. Each call is collected as a use in the answer. */
  fetch: FetchLike;
  /**
   * The dispatch's options, for a caller that does not carry them in the call. The call's own `config`
   * wins: its `baseUrl`, and its `callbackBase`, which addresses each document's callback to
   * `scriveCallbackPath` under that origin (#3377).
   */
  options?: ScriveConnectorOptions;
  /**
   * In process only: this connection's state, read and written as the call runs, and no write
   * answered. Absent, the call's own `state` is the ledger and its writes are answered.
   */
  state?: ConnectionContext['state'];
  /**
   * In process only: the delivery's own doors. A dispatch is served with them, or with what the call
   * carries opened (`opened`), never both.
   */
  delivery?: ScriveCallDelivery;
  /**
   * The bytes of each attachment a dispatch's call declares opened (`opened.attachments`), in the order
   * declared. Each is read once, as the document goes on to Scrive.
   */
  attachments?: readonly ScriveCallAttachmentBytes[];
  /** In process only: a reconcile's doors into the one scope the call names. A reconcile is served only with them. */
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
 * Serve one call. A call the contract does not admit (malformed, another provider, a role Scrive does
 * not serve here, no provider base) is a 400 the platform reports as its own failure, never as the
 * tenant's credential being refused. A call that ran answers 200: a probe's verdict is its result,
 * and a call that failed is `ok: false`, carrying its status and who refused (or, for a `reconcile`
 * with `rethrow`, its error thrown).
 */
export async function runScriveCall(body: unknown, deps: ScriveCallDeps): Promise<ScriveCallAnswer> {
  const split = splitOpened(body);
  const parsed = connectorScriptCallRequest.safeParse(split.rest);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 400, body: { error: `not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() } };
  }
  const req = parsed.data;
  if (req.provider !== 'scrive') return { status: 400, body: { error: `this connector serves scrive, not ${req.provider}` } };
  if (split.opened !== undefined && req.role !== 'dispatch') return { status: 400, body: { error: `not a connector call: a ${req.role} carries nothing opened` } };
  const opened = split.opened === undefined ? undefined : openedSchema.safeParse(split.opened);
  if (opened && !opened.success) return { status: 400, body: { error: `not a connector call: opened ${opened.error.issues[0]?.message ?? ''}`.trim() } };
  if (opened && deps.delivery) {
    return { status: 400, body: { error: 'a scrive dispatch is handed its delivery’s doors or carries what was opened for it, never both' } };
  }
  const delivery = deps.delivery ?? (opened ? openedDelivery(opened.data, deps.attachments ?? []) : undefined);
  const served = ['probe', 'probe-candidate', 'activity', ...(delivery ? ['dispatch'] : []), ...(deps.landing ? ['reconcile'] : [])];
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
  // The ledger: the live one handed beside the call, or the call's own, whose writes are answered.
  const carried = !deps.state && 'state' in req ? carriedLedger(req.state) : undefined;
  const ledger = deps.state ?? carried?.state;
  try {
    const result = await runRole(req, baseUrl, fetch, { ...deps, ...(ledger ? { state: ledger } : {}), ...(delivery ? { delivery } : {}) });
    // A probe and an activity read write no state; a dispatch and a reconcile write the ledger, live or answered.
    return { status: 200, body: { ok: true, result, state: carried?.writes() ?? [], uses } };
  } catch (e) {
    if (deps.rethrow && req.role === 'reconcile') throw e;
    return { status: 200, body: { ok: false, refused: isConnectorRefusal(e), error: message(e), uses, ...connectorCallFailureOf(e) } };
  }
}

/**
 * The ledger as a call carries it (`state`), read and written as a live one is, with every write kept
 * to be answered: the last value per key, `null` for a deleted one.
 */
function carriedLedger(rows: readonly { key: string; value: unknown }[]): { state: ConnectionContext['state']; writes(): { key: string; value: unknown }[] } {
  const carried = new Map(rows.map((r) => [r.key, r.value]));
  const written = new Map<string, unknown>();
  const current = (key: string): unknown => (written.has(key) ? (written.get(key) ?? undefined) : carried.get(key));
  return {
    state: {
      get: async (key) => current(key),
      put: async (key, value) => void written.set(key, value ?? null),
      list: async (prefix = '') =>
        [...new Set([...carried.keys(), ...written.keys()])]
          .filter((key) => key.startsWith(prefix))
          .sort()
          .flatMap((key) => {
            const value = current(key);
            return value === undefined ? [] : [{ key, value }];
          }),
    },
    writes: () => [...written].map(([key, value]) => ({ key, value })),
  };
}

/**
 * The delivery a dispatch reads when the call carries what the platform opened: each sealed contact
 * answered from the value carried beside its cell, and the bound document from the bytes beside the
 * call. A cell the call does not carry fails the call rather than reaching for a key the connector does
 * not hold; an attachment it does not declare reads as one the scope does not hold, as the door answers.
 */
function openedDelivery(opened: ScriveCallOpened, attachments: readonly ScriveCallAttachmentBytes[]): ScriveCallDelivery {
  return {
    unseal: async (sealed) => {
      const cell = opened.cells.find((c) => c.keyId === sealed.keyId && c.ciphertext === sealed.ciphertext);
      if (!cell) throw new Error(`the call carries no opened value for a sealed contact under key ${sealed.keyId}; nothing was sent`);
      return cell.value;
    },
    openAttachmentStream: async (attachmentId) => {
      const at = opened.attachments.findIndex((a) => a.id === attachmentId);
      if (at < 0) return null;
      const declared = opened.attachments[at]!;
      const stream = attachments[at];
      if (!stream) throw new Error(`the call declares attachment ${attachmentId} opened and carries no bytes for it; nothing was sent`);
      return { record: { id: declared.id, filename: declared.filename }, body: { stream, length: declared.length } };
    },
  };
}

async function runRole(req: ConnectorScriptCallRequest, baseUrl: string, fetch: FetchLike, deps: ScriveCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeScriveSecret(req.secret, { fetch, baseUrl });
  if (req.role === 'probe') return probeScriveConnection({ secret: req.connection.secret, fetch }, { baseUrl });
  if (req.role === 'activity') {
    if (!deps.state) throw new ConnectorRefusal('activity is not served by the scrive connector without its ledger');
    return scriveConnectionActivity(
      { state: deps.state, connection: { secret: req.connection.secret, fetch } },
      { baseUrl, live: req.live, source: req.source },
    );
  }
  if (req.role === 'reconcile') {
    if (!deps.state || !deps.landing) throw new ConnectorRefusal('reconcile is not served by the scrive connector without its ledger and the scope’s doors');
    const { secret, ...connection } = req.connection;
    return reconcileScriveRecord(
      { connection, secret, fetch, state: deps.state, scopeId: req.scopeId, scope: deps.landing.scope, attachments: deps.landing.attachments },
      req.record,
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
  const callbackBase = 'config' in req ? req.config?.callbackBase : undefined;
  const callback = callbackBase ? { callbackUrl: (ref: Parameters<typeof scriveCallbackPath>[0]) => `${callbackBase.replace(/\/+$/, '')}${scriveCallbackPath(ref)}` } : {};
  await scriveConnector({ ...deps.options, baseUrl, ...callback })(ctx, req.event);
  return null;
}

/**
 * What the platform's return door (`firstPartyReturnDoor` in `@substrat-run/control-plane-api`) makes a
 * `reconcile` call through, in process (#3377): the configuration the call carries, read per call so a
 * missing provider base fails that call alone, and the call served by {@link runScriveCall} with the
 * call's one scope's doors handed beside it, and the ledger too unless the call carries its row. A call
 * the connector does not admit throws.
 */
export function scriveReturnCalls(options: {
  baseUrl: string | (() => string);
  honourHeld?: boolean;
  /** Each call carries its ledger row, and the platform applies the writes answered ({@link scriveCallState}). */
  carried?: true;
}): {
  config(): Record<string, string>;
  carriedState?: typeof scriveCallState;
  serve(
    request: unknown,
    io: { fetch: FetchLike; state?: ConnectionContext['state']; scope(): Promise<ScriveScopeDoor>; attachments(): Promise<ScriveAttachmentDoor>; rethrow?: boolean },
  ): Promise<ConnectorCallResponse>;
} {
  const baseUrl = () => (typeof options.baseUrl === 'string' ? options.baseUrl : options.baseUrl());
  return {
    config: () => scriveCallConfig({ baseUrl: baseUrl() }),
    ...(options.carried ? { carriedState: scriveCallState } : {}),
    serve: async (request, io) => {
      const answer = await runScriveCall(request, {
        fetch: io.fetch,
        // Handed none, the platform carried the row in the call and applies the writes answered.
        ...(io.state ? { state: io.state } : {}),
        landing: { scope: io.scope, attachments: io.attachments },
        ...(io.rethrow ? { rethrow: true } : {}),
        ...(options.honourHeld ? { honourHeld: true } : {}),
      });
      if (answer.status !== 200) throw new Error(answer.body.error);
      return answer.body;
    },
  };
}
