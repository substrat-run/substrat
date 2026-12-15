import type { ConnectionContext, ConnectorUploadInput, OpenedAttachmentStream, SealedSecret } from '@substrat-run/kernel';
import type { ScriveApiConnection } from './api.js';
import type { ScriveReconcileResult } from './index.js';

/**
 * What the Scrive connector is handed: one connection's worth of the platform per call, and
 * nothing that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose.
 *
 * Each is `ConnectionContext` (the connection, its opened credential, a `fetch` the platform
 * records as that connection's uses, and that connection's own state) plus the doors one kind of
 * call needs. The platform builds them; the connector only names their shape, so it depends on
 * the kernel's types and on no host.
 *
 * `state` is the ledger, handed one of two ways (#3377, D-73). Live, it is read and written as a call
 * runs, and a write made by one call (a withdrawal settling a row, say) is re-read by another before
 * it writes. Carried in the call, it is the rows `scriveCallState` names, a snapshot, and the call's
 * writes are answered for the platform to apply; the platform serializes the calls on one signing
 * instance, so nothing another call writes can land between the snapshot and the writes. The live
 * door is the default; the carried one is what a call over a hop would be handed.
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
  openAttachmentStream(attachmentId: string): Promise<ScriveBoundDocument | null>;
}

/**
 * What a dispatch reads of the document it sends: its id and filename, and its bytes as they are read.
 * The platform's opened stream is one; so is one a call carries (#3377), which declares no more.
 */
export interface ScriveBoundDocument {
  readonly record: Pick<OpenedAttachmentStream['record'], 'id' | 'filename'>;
  readonly body: OpenedAttachmentStream['body'];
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
 * Inside one `reconcile` call (#3377): the connection the platform opened for it, and doors into the ONE
 * scope the call names, which is where the reconciled record says its document was sent from. The
 * platform binds both doors to this connection and that scope, so nothing a ledger row says can reach
 * another.
 */
export interface ScriveReturnContext extends ConnectionContext {
  /** The scope the call was opened for. */
  readonly scopeId: string;
  scope(): Promise<ScriveScopeDoor>;
  attachments(): Promise<ScriveAttachmentDoor>;
}

/** Where one dispatch ledger row lands, as the connector reads it: what a `reconcile` call is opened for. */
export interface ScriveReturnTarget {
  /** The signing instance: the row's key, the call's `record`. */
  record: string;
  tenantId: string;
  vertical: string;
  /** The scope the document was sent from, and the one the call lands in. */
  scopeId: string;
}

/**
 * The return path (the sweep, a callback, an explicit reconcile), which starts from a connection id
 * rather than an opened connection: the connection's ledger, which reads without opening anything, and
 * `reconcile`, which is the platform's call of the contract's `reconcile` role for one row (#3377).
 *
 * There is no opener. The platform opens the connection where the target says, and only if it IS
 * `connectionId`: a connection revoked and replaced under the same tenant and vertical is another
 * connection, and is refused. A connection the target's scope owns (a named environment's own, #3530
 * step 6) is opened only for that scope and only while it may make effects; the platform decides which.
 * A connection that cannot be opened is refused before Scrive is asked anything.
 */
export interface ScriveReturnDoor {
  readonly connectionId: string;
  readonly state: ConnectionContext['state'];
  reconcile(target: ScriveReturnTarget): Promise<ScriveReconcileResult>;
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
