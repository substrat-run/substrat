import {
  connectionId as connectionIdSchema,
  permissionKey,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type Connection,
  type ConnectionId,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { ConnectionOfTenant, ScopeAttachments, ScopeHost, ScopeStub } from '@substrat-run/kernel';
import { connectionStateOf, type FirstPartyConnectionState } from './first-party-connections.js';

/**
 * The doors a MINTED provider is handed (#3377): one whose connections the platform makes itself,
 * for a scope, rather than one a tenant pastes a credential into. Mail-in is the first (#2611): an
 * address is a connection, minted on request and revoked on request, and a message names it only by
 * its minted tag.
 *
 * The provider's code says what to mint and reads what an address holds; the platform holds the
 * host, so it is the one that creates, grants, revokes and looks across tenants. Each door here is
 * bound before the provider sees it: to one connection id, to one tenant and provider, or (the SMTP
 * time lookup) to one provider's minted tags, and it acts as the actor the platform names.
 */

/**
 * One minted connection: its state, doors into the scopes of its tenant and vertical as the
 * connection (`getConnectorScope` / `getConnectorAttachments`, which refuse a scope it may not reach),
 * and a recorder of its uses, which a provider that calls nobody has no recorded `fetch` for.
 */
export interface MintedConnection {
  readonly connectionId: ConnectionId;
  /** The connection's tenant, where the door was opened with it (`of`). */
  readonly tenantId?: TenantId;
  readonly state: FirstPartyConnectionState;
  scope(scopeId: string): Promise<ScopeStub>;
  attachments(scopeId: string): Promise<ScopeAttachments>;
  recordUse(outcome: { ok: true } | { ok: false; error: string }): Promise<void>;
}

/** The door for one minted connection id. Throws on an id that is not one. `of`: its tenant, where the caller read its row (K-68). */
export function mintedConnectionDoor(host: Pick<ScopeHost, 'admin' | 'getConnectorScope' | 'getConnectorAttachments'>, id: string, of?: ConnectionOfTenant): MintedConnection {
  const connectionId = connectionIdSchema.parse(id);
  return {
    connectionId,
    ...(of ? { tenantId: of.tenantId } : {}),
    state: connectionStateOf(host.admin, connectionId, of),
    scope: (scopeId) => host.getConnectorScope(connectionId, scopeIdSchema.parse(scopeId), of),
    attachments: (scopeId) => host.getConnectorAttachments(connectionId, scopeIdSchema.parse(scopeId), undefined, of),
    recordUse: (outcome) => host.admin.recordConnectionUse(connectionId, outcome, of),
  };
}

/**
 * The lookup by minted tag (a mail-in address's `+tag`): the live connection of `provider` whose
 * `externalAccountRef` is the tag, as its door, or `null`. The one door here that looks across
 * tenants, because the message that asks names no tenant: it asks whose the tag is, then reads that
 * tenant's connections alone (K-68). It answers one connection, never a list.
 */
export function mintedConnectionsByAccount(
  host: Pick<ScopeHost, 'admin' | 'getConnectorScope' | 'getConnectorAttachments'>,
  actor: PlatformActorId,
  provider: string,
): (externalAccountRef: string) => Promise<MintedConnection | null> {
  return async (externalAccountRef) => {
    const tenantId = await host.admin.connectionTenant({ mailAddress: externalAccountRef });
    if (tenantId === null) return null;
    const rows = await host.admin.listConnections(actor, { tenantId, provider, externalAccountRef });
    const live = rows.find((r) => !r.revokedAt);
    return live ? mintedConnectionDoor(host, live.id, { tenantId: live.tenantId }) : null;
  };
}

/** What a mint writes: the connection, and the one grant it holds, on one scope. */
export interface MintedConnectionInput {
  id: ConnectionId;
  vertical: string;
  label: string;
  externalAccountRef: string;
  secret: Record<string, string>;
  createdBy: string;
  permission: string;
  scopeId: ScopeId;
}

/** One tenant's connections of one minted provider, and the verbs their life takes. */
export interface MintedConnectionBook {
  readonly tenantId: TenantId;
  /** This tenant's connections of the provider, revoked ones included. */
  connections(): Promise<Connection[]>;
  /** One of them, as its door. Refused for an id this book has not listed or minted. */
  address(id: ConnectionId): MintedConnection;
  /** A scope of this tenant, or `undefined`. */
  scope(scopeId: ScopeId): Promise<Scope | undefined>;
  /** Create the connection and grant it the key on its scope; answer it as stored. */
  mint(input: MintedConnectionInput): Promise<Connection>;
  /** Revoke one of them. Refused for an id this book has not listed or minted. */
  revoke(id: ConnectionId): Promise<void>;
}

/**
 * The book for `tenantId`'s connections of `provider`, acting as `actor`. Bound to the tenant the
 * caller was proven to act for: every read and write names it, and a connection id is admitted only
 * once the book has listed or minted it as one of this tenant's, so an id read from anywhere else
 * reaches nothing. `host` is the caller's, so a tenant API call made for a person (#977) still names
 * that person in the admin log beside `actor`.
 */
export function mintedConnectionBook(host: ScopeHost, actor: PlatformActorId, tenantId: string, provider: string): MintedConnectionBook {
  const tenant = tenantIdSchema.parse(tenantId);
  const known = new Set<string>();
  const held = (id: ConnectionId): ConnectionId => {
    if (!known.has(id)) throw new Error(`connection ${id} is not one of tenant ${tenant}'s '${provider}' connections`);
    return id;
  };
  return {
    tenantId: tenant,
    connections: async () => {
      const rows = await host.admin.listConnections(actor, { tenantId: tenant, provider });
      for (const r of rows) known.add(r.id);
      return rows;
    },
    address: (id) => mintedConnectionDoor(host, held(id), { tenantId: tenant }),
    scope: (scopeId) => host.admin.getScopeRecord(actor, tenant, scopeId),
    mint: async (input) => {
      await host.admin.createConnection(actor, {
        id: input.id,
        tenantId: tenant,
        vertical: input.vertical,
        provider,
        label: input.label,
        externalAccountRef: input.externalAccountRef,
        secret: input.secret,
        createdBy: input.createdBy,
      });
      known.add(input.id);
      await host.admin.grantToConnection(actor, {
        connectionId: input.id,
        permission: permissionKey.parse(input.permission),
        node: { tenantId: tenant, scopeId: input.scopeId },
        grantedBy: actor,
      });
      const row = (await host.admin.listConnections(actor, { tenantId: tenant, provider, externalAccountRef: input.externalAccountRef }))[0];
      if (!row) throw new Error(`the connection for ${input.label} was created and cannot be read back`);
      return row;
    },
    revoke: async (id) => host.admin.revokeConnection(actor, held(id), { tenantId: tenant }),
  };
}
