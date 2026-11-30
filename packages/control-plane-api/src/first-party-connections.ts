import { connectionId as connectionIdSchema, scopeId as scopeIdSchema, tenantId as tenantIdSchema, type ConnectionId, type DomainEvent } from '@substrat-run/contracts';
import {
  deadlineFetch,
  settleConnectionUse,
  type ConnectionContext,
  type ConnectorContext,
  type ConnectorOptions,
  type FetchLike,
  type HostAdmin,
  type OpenedAttachmentStream,
  type SealedSecret,
  type ScopeAttachments,
  type ScopeHost,
  type ScopeStub,
} from '@substrat-run/kernel';

/**
 * One connection's worth of a host, for a first-party connector (#3377).
 *
 * A first-party connector is handed the connection a call is for and nothing that reaches past it:
 * no `ScopeHost`, no `HostAdmin`, no tenant to choose. The platform holds the host, so the platform
 * builds what the connector is handed, here, from the verbs a host has: this connection's state,
 * a `fetch` bounded and recorded against it, and doors into scopes that act as it. The control plane
 * and a node self-host (`demos/meridian`) build the same capability with the same code.
 *
 * Every door is bound to ONE connection id before the connector sees it. The scope and attachment
 * doors are the host's `getConnectorScope` / `getConnectorAttachments` for that id, which refuse a
 * scope outside its tenant or not running its vertical, so an id a connector read out of its own
 * state cannot reach anything the connection may not.
 */

/** A connection's own state rows, and nobody else's: the connector names keys, never the connection. */
export function connectionStateOf(admin: HostAdmin, id: ConnectionId): ConnectionContext['state'] {
  return {
    get: (key) => admin.getConnectorState(id, key),
    put: (key, value) => admin.putConnectorState(id, key, value),
    list: (prefix) => admin.listConnectorState(id, prefix),
  };
}

/**
 * Sanctioned egress for one connection: bounded by `timeoutMs`, and each call recorded as a use of
 * this connection (health, connections.md §3.7) with its timing (#1691), as a drain's opened
 * connection records them.
 */
export function recordedConnectionFetch(admin: HostAdmin, id: ConnectionId, provider: string, fetch: FetchLike, timeoutMs: number): FetchLike {
  const bounded = deadlineFetch(fetch, timeoutMs);
  return async (input, init) => {
    const started = Date.now();
    try {
      const res = await bounded(input, init);
      await admin.recordConnectionUse(id, settleConnectionUse(provider, Date.now() - started, { response: res }));
      return res;
    } catch (err) {
      await admin.recordConnectionUse(id, settleConnectionUse(provider, Date.now() - started, { error: err }));
      throw err;
    }
  };
}

/** A connection opened top-level (a probe, a sweep, a callback, a console read), with doors into its scopes. */
export interface FirstPartyConnection extends ConnectionContext {
  /** A scope of this connection's tenant and vertical, as the connection (`getConnectorScope`). */
  scope(scopeId: string): Promise<ScopeStub>;
  /** That scope's attachment surface, as the connection (`getConnectorAttachments`). */
  attachments(scopeId: string): Promise<ScopeAttachments>;
}

export interface FirstPartyConnectionAt {
  tenantId: string;
  vertical: string;
  provider: string;
  /** The connection the call is for. Set, any other live connection at (tenant, vertical) is refused. */
  connectionId?: string;
  externalAccountRef?: string | null;
  ownerScopeId?: string | null;
}

export interface FirstPartyConnectionIo {
  /** The runtime's egress, which each call of the opened connection goes through. */
  fetch: FetchLike;
  /** Bound on each provider call. Default 30 s, the drain's. */
  timeoutMs?: number;
}

/**
 * Open the live connection at (tenant, vertical, provider) and hand it on as a connector sees it.
 * Throws when there is none, or when it is not `at.connectionId`: a call for one connection is never
 * handed another, a connection revoked and replaced under the same key included.
 */
export async function openFirstPartyConnection(host: ScopeHost, at: FirstPartyConnectionAt, io: FirstPartyConnectionIo): Promise<FirstPartyConnection> {
  const tenant = tenantIdSchema.parse(at.tenantId);
  const open = await host.admin.openConnection(
    tenant,
    at.vertical,
    at.provider,
    at.externalAccountRef ?? undefined,
    at.ownerScopeId ? scopeIdSchema.parse(at.ownerScopeId) : undefined,
  );
  if (!open) throw new Error(`no live '${at.provider}' connection for tenant ${at.tenantId} / vertical '${at.vertical}'`);
  if (at.connectionId !== undefined && open.id !== at.connectionId) {
    throw new Error(
      `the live '${at.provider}' connection for tenant ${at.tenantId} / vertical '${at.vertical}' is ${open.id}, not ${at.connectionId}: ` +
        `a call for one connection is never handed another`,
    );
  }
  const id = open.id;
  return {
    connection: {
      id,
      provider: at.provider,
      tenantId: tenant,
      vertical: at.vertical,
      externalAccountRef: at.externalAccountRef ?? null,
      expiresAt: open.expiresAt,
    },
    secret: open.secret,
    fetch: recordedConnectionFetch(host.admin, id, at.provider, io.fetch, io.timeoutMs ?? 30_000),
    state: connectionStateOf(host.admin, id),
    scope: (scopeId) => host.getConnectorScope(id, scopeIdSchema.parse(scopeId)),
    attachments: (scopeId) => host.getConnectorAttachments(id, scopeIdSchema.parse(scopeId)),
  };
}

/**
 * The door for a call that starts from a bare connection id (a sweep, a callback): its state, which
 * reads without opening anything, and an opener held to that id. `open` takes where the caller's
 * own records say the connection lives; {@link openFirstPartyConnection} refuses any other.
 *
 * Throws on an id that is not one, so a callback route answers a malformed URL before reading.
 */
export function firstPartyConnectionDoor(
  host: ScopeHost,
  id: string,
  provider: string,
  io: FirstPartyConnectionIo,
): { connectionId: ConnectionId; state: ConnectionContext['state']; open(at: { tenantId: string; vertical: string }): Promise<FirstPartyConnection> } {
  const connectionId = connectionIdSchema.parse(id);
  return {
    connectionId,
    state: connectionStateOf(host.admin, connectionId),
    open: (at) => openFirstPartyConnection(host, { ...at, provider, connectionId }, io),
  };
}

/** A delivery's connection, as a first-party connector's dispatch is handed it. */
export interface DeliveryConnection extends ConnectionContext {
  /** The scope the delivered event came from. */
  readonly scopeId: string;
  unseal(sealed: SealedSecret): Promise<string>;
  openAttachmentStream(attachmentId: string): Promise<OpenedAttachmentStream | null>;
}

/**
 * The drain's opened connection for one delivery, narrowed to what a connector is handed: the
 * connection, its credential, the drain's `fetch` (bounded by the delivery's timeout and recorded),
 * this connection's state, and the delivery's own doors (a sealed cell opened by this connection's
 * key, the delivered entity's attachments). The `admin` the drain's context carries stays here.
 *
 * Throws when the tenant holds no live connection of `provider` for the scope's vertical, as
 * `ctx.connection` does. With `ifAny`, that is `null` instead, for an event that needs no
 * connection (it costs one more directory read, so only such an event asks).
 */
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string): Promise<DeliveryConnection>;
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string, options: { ifAny: true }): Promise<DeliveryConnection | null>;
export async function deliveryConnectionOf(ctx: ConnectorContext, provider: string, options?: { ifAny: true }): Promise<DeliveryConnection | null> {
  if (options?.ifAny && !(await ctx.admin.openConnection(ctx.tenantId, ctx.vertical, provider))) return null;
  const conn = await ctx.connection(provider);
  return {
    connection: {
      id: conn.id,
      provider,
      tenantId: ctx.tenantId,
      vertical: ctx.vertical,
      // A drain opens the (tenant, vertical) connection by key, and names no account.
      externalAccountRef: null,
      expiresAt: conn.expiresAt,
    },
    secret: conn.secret,
    fetch: conn.fetch,
    state: connectionStateOf(ctx.admin, conn.id),
    scopeId: ctx.scopeId,
    unseal: (sealed) => conn.unseal(sealed),
    openAttachmentStream: (attachmentId) => conn.openAttachmentStream(attachmentId),
  };
}

/** A first-party connector a host runs itself, as {@link registerFirstPartyConnector} registers it. */
export interface FirstPartyConnectorRegistration {
  provider: string;
  /** One per event: a host registration takes one event type. */
  registrations: readonly { id: string; eventType: string; provider: string }[];
  retry?: ConnectorOptions;
  /** Event types ignored, rather than failed, for a tenant that holds no live connection. */
  quietWithout?: readonly string[];
  handler(ctx: DeliveryConnection, event: DomainEvent): Promise<void>;
}

/**
 * Register a first-party connector on a host that runs it in its own process (a node self-host):
 * each delivery is handed {@link deliveryConnectionOf}, never the host. A tenant with no live
 * connection fails the delivery, as the drain's `ctx.connection` does, unless the event is one the
 * connector names as needing none (`quietWithout`), which is then delivered and does nothing.
 */
export function registerFirstPartyConnector(
  host: Pick<ScopeHost, 'registerConnector'>,
  spec: FirstPartyConnectorRegistration,
): void {
  const run = async (ctx: ConnectorContext, event: DomainEvent): Promise<void> => {
    const delivery = spec.quietWithout?.includes(event.type)
      ? await deliveryConnectionOf(ctx, spec.provider, { ifAny: true })
      : await deliveryConnectionOf(ctx, spec.provider);
    if (delivery) await spec.handler(delivery, event);
  };
  for (const r of spec.registrations) {
    host.registerConnector(r.id, r.eventType, run, { ...spec.retry, ...(r.id === r.provider ? {} : { provider: spec.retry?.provider ?? r.provider }) });
  }
}
