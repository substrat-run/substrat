import type { ConnectionContext, ConnectorUploadInput, OpenedAttachmentStream, SealedSecret } from '@substrat-run/kernel';
import type { ScriveApiConnection } from './api.js';

/**
 * What the Scrive connector is handed: one connection's worth of the platform per call, and
 * nothing that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose.
 *
 * Each is `ConnectionContext` (the connection, its opened credential, a `fetch` the platform
 * records as that connection's uses, and that connection's own state) plus the doors one kind of
 * call needs. The platform builds them; the connector only names their shape, so it depends on
 * the kernel's types and on no host.
 *
 * `state` is live: Scrive's dispatch ledger is read and written as a call runs, and a write made
 * by one call (a withdrawal settling a row, say) is re-read by another before it writes. A call
 * carried over a hop would hold a snapshot instead, which this connector's ledger does not survive,
 * so every Scrive call that touches the ledger runs in the control plane's process.
 */

/**
 * A delivery (`protocol.signatures-requested`, `protocol.voided`, `protocol.signatures-cancelled`):
 * the connection, the one scope the event came from, and that delivery's own doors.
 */
export interface ScriveDeliveryContext extends ConnectionContext {
  /** The scope the delivered event came from. */
  readonly scopeId: string;
  /**
   * Open a cell the scope sealed to THIS connection (#687). The private key never reaches the
   * connector: the platform picks it by the cell's own key id.
   */
  unseal(sealed: SealedSecret): Promise<string>;
  /**
   * Read one attachment of the delivered event's entity as a stream (#711, #2514). Admitted by the
   * delivery itself, never by a standing grant; `null` for an id the scope does not hold.
   */
  openAttachmentStream(attachmentId: string): Promise<OpenedAttachmentStream | null>;
}

/** A door into one scope, as the connection: its grants decide what an invoke may do. */
export interface ScriveScopeDoor {
  invoke(operation: string, input?: unknown): Promise<unknown>;
}

/** The attachment surface of one scope, as the connection: its `protocol:attach` grant decides. */
export interface ScriveAttachmentDoor {
  upload(input: ConnectorUploadInput): Promise<{ id: string }>;
}

/**
 * The return path (a reconcile, the sweep, a callback): the connection, and doors into the scopes
 * of ITS tenant and vertical. The platform binds both doors to this connection, so a scope the
 * connection may not reach is refused there, whatever id the ledger names.
 */
export interface ScriveReturnContext extends ConnectionContext {
  scope(scopeId: string): Promise<ScriveScopeDoor>;
  attachments(scopeId: string): Promise<ScriveAttachmentDoor>;
}

/**
 * A call that starts from a connection id rather than an opened connection: the sweep, and a
 * callback, which must read the ledger to verify its token before anything is opened.
 *
 * `open` takes where the connection's ledger says it lives, and the platform opens the connection
 * there only if it IS `connectionId`: a connection revoked and replaced under the same tenant and
 * vertical is another connection, and this door refuses it.
 *
 * `scopeId` is the scope the ledger says the document was sent from. A connection that scope owns
 * (a named environment's own, #3530 step 6) is opened only for it; the platform decides which.
 */
export interface ScriveConnectionDoor {
  readonly connectionId: string;
  readonly state: ConnectionContext['state'];
  open(at: { tenantId: string; vertical: string; scopeId?: string }): Promise<ScriveReturnContext>;
}

/**
 * A console read of one connection: its ledger, and, when the read asks the provider (the live join,
 * Scrive's own archive), the connection the call was opened for. That read is the contract's
 * `activity` role (#3377): the platform opens the connection before the call and hands its
 * credential in it, so nothing here opens anything. A ledger read is no call and is handed no
 * connection, so it still answers for a connection whose credential cannot be opened.
 */
export interface ScriveInspection {
  readonly state: ConnectionContext['state'];
  /** The call's connection: its credential and the `fetch` the platform records against it. */
  readonly connection?: ScriveApiConnection;
}
