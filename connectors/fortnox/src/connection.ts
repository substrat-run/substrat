import type { AttachmentRecord } from '@substrat-run/contracts';
import type { ConnectionContext, ConnectorUploadInput } from '@substrat-run/kernel';

/**
 * What the Fortnox connector is handed: one connection's worth of the platform per call, and
 * nothing that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose. The
 * platform builds these (`@substrat-run/control-plane-api`'s first-party connection doors); the
 * connector only names their shape, from types that exist at its peer floor.
 */

/** A connection's own state rows: the connector names keys, never the connection. */
export type FortnoxConnectionState = ConnectionContext['state'];

/**
 * An opened connection (a sweep's binding, a poll on request): the credential, a `fetch` bounded and
 * recorded as this connection's uses as it is made, this connection's state, and doors into its
 * scopes that act as the connection. The platform opens only the connection the door is held to, so
 * the credential that reads and the identity that lands are one connection.
 */
export interface FortnoxOpened extends ConnectionContext {
  /** A scope of this connection's tenant and vertical, as the connection: the landing invoke. */
  scope(scopeId: string): Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;
  /** That scope's attachment surface, as the connection: an invoice's files. */
  attachments(scopeId: string): Promise<{ upload(input: ConnectorUploadInput): Promise<AttachmentRecord> }>;
}

/**
 * A call that starts from a connection id (a sweep, a poll of one scope): its state, which reads
 * without opening anything, and an opener that takes where a binding says the connection lives —
 * the company it is keyed on (#2316) and the scope that owns it (#3410). The platform opens it there
 * only if it IS `connectionId`, so a binding written against another connection is refused.
 */
export interface FortnoxConnectionDoor {
  readonly connectionId: string;
  readonly state: FortnoxConnectionState;
  open(at: { tenantId: string; vertical: string; externalAccountRef?: string | null; ownerScopeId?: string | null }): Promise<FortnoxOpened>;
}

/** The binding verbs: this connection's state, and whether it holds a key in one of its scopes. */
export interface FortnoxBindingDoor {
  readonly state: FortnoxConnectionState;
  /**
   * Whether THIS connection holds `permission` on the scope, read off the tuples the landing invoke is
   * gated on (`connectionGrantsInScope`), not off a directory row that may not have reached it.
   */
  holds(target: { tenantId: string; scopeId: string; permission: string }): Promise<boolean>;
}
