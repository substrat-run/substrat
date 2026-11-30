import type { AttachmentRecord, Connection, ConnectionId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ConnectionContext, ConnectorUploadInput } from '@substrat-run/kernel';

/**
 * What the mail-in connector is handed (#3377): one address's connection per call, or one tenant's
 * addresses, and nothing that reaches past them. No `ScopeHost`, no `HostAdmin`. The platform builds
 * these from its host (`@substrat-run/control-plane-api`'s minted-connection doors); the connector
 * only names their shape, from types that exist at its peer floor.
 *
 * Mail-in has no provider to call: an address is a connection the platform mints, and a message is
 * handed to the platform by Email Routing. So none of these carry a credential or a `fetch`. What
 * one address's work needs is its own state (written by compare and swap: the delivery's claim, the
 * quota, the counts), doors into the one scope it lands in, and a way to record a use of it, which a
 * connector that calls a provider gets from its recorded `fetch`.
 */

/** An address's own state, with a compare-and-swap write. */
export type MailInState = ConnectionContext['state'] & {
  /**
   * Write `value` (`null` deletes) only while the row still holds `expected` (`undefined` for no row,
   * `null` for a tombstone). Answers whether it wrote.
   */
  swap(key: string, expected: unknown, value: unknown): Promise<boolean>;
};

/**
 * One address's connection: its state, and doors into a scope of its tenant and vertical as the
 * connection. The platform binds both doors to this connection, so a scope its grants do not reach
 * is refused there, whatever id the binding names.
 */
export interface MailInConnection {
  readonly connectionId: ConnectionId;
  readonly state: MailInState;
  scope(scopeId: string): Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;
  attachments(scopeId: string): Promise<{ upload(input: ConnectorUploadInput): Promise<AttachmentRecord> }>;
  /** Record a use of this connection, as its health reads it. */
  recordUse(outcome: { ok: true } | { ok: false; error: string }): Promise<void>;
}

/**
 * The SMTP-time lookup: the live address connection whose minted tag is `tag`, or `null`. Answered by
 * the platform, which is the only one that may look across tenants; the connector hands it a tag it
 * has already held to the shape the platform mints.
 */
export type MailInRecipients = (tag: string) => Promise<MailInConnection | null>;

/** What minting an address writes on the platform: its connection, and the one grant it holds. */
export interface MailInMint {
  id: ConnectionId;
  vertical: string;
  /** The address, the connection's label. */
  label: string;
  /** The minted tag, which the SMTP-time lookup selects on. */
  externalAccountRef: string;
  secret: Record<string, string>;
  createdBy: string;
  /** The landing's key, granted to the connection on `scopeId` alone. */
  permission: string;
  scopeId: ScopeId;
}

/**
 * One tenant's mail-in addresses, for an address's life (request, rotate, revoke, read). The platform
 * binds it to one tenant, the one the caller was proven to act for, and acts as mail-in's own actor,
 * so the admin log reads every create, grant and revoke as mail-in's.
 */
export interface MailInAddressBook {
  readonly tenantId: TenantId;
  /** This tenant's mail-in connections, revoked ones included. */
  connections(): Promise<Connection[]>;
  /** One of this tenant's mail-in connections, as an address: refused for any other. */
  address(id: ConnectionId): MailInConnection;
  /** A scope of this tenant, or `undefined`. */
  scope(scopeId: ScopeId): Promise<Scope | undefined>;
  /** Create the connection and grant it the key on its scope. Answers the connection as stored. */
  mint(input: MailInMint): Promise<Connection>;
  /** Revoke one of this tenant's mail-in connections: its grant is tombstoned and its state deleted. */
  revoke(id: ConnectionId): Promise<void>;
}
