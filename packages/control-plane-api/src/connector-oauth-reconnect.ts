import { isPrimaryScope, type ScopeHost } from '@substrat-run/kernel';
import {
  connectionId as connectionIdSchema,
  isVerticalConnectorProvider,
  z,
  type ConnectUrlRelayResult,
  type Connection,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectUrlRelayError, mintConnectRound, type ConnectUrlRelayOptions } from './connect-url.js';
import { connectorOAuthLapsed } from './connector-oauth.js';

/**
 * Connect an app-defined connector's lapsed sign-in again, asked for from the dashboard (#4806).
 *
 * The round is the one the app starts (`mintConnectRound`), with one thing added to its signed state: the
 * connection it renews. The callback stores the new token on that connection when the provider names the
 * account it already holds, and stores nothing otherwise, so this door never makes a connection. Nor does
 * it grant: the round names a scope the connection already holds a key in, chosen here and never by the
 * caller, and the store of a renewal grants nothing.
 *
 * Only the tenant's connections. A scope's own is changed by that scope alone (#2732), so it is connected
 * again from inside the app, as before.
 */
export const connectorReconnectRequest = z.object({
  /** The person whose permission-checked act asked for it. */
  requestedBy: z.string().min(1),
  /** The dashboard's page the person comes back to, however the round ends. */
  returnPath: z.string().min(1).max(512),
});

/** The person who pressed the button is about to click through: the in-session round's own ceiling. */
const TTL_MS = 900_000;

/** An active install of the connection's app where the connection holds a key, or undefined when there is none. */
async function heldScopeOf(host: ScopeHost, actor: PlatformActorId, row: Connection): Promise<ScopeId | undefined> {
  const grants = await host.admin.listConnectionGrants(actor, row.tenantId);
  const held = new Set(grants.flatMap((g) => (g.connectionId === row.id && g.revokedAt === null && g.scopeId !== null ? [g.scopeId] : [])));
  for (const id of held) {
    const scope = await host.admin.getScopeRecord(actor, row.tenantId, id);
    if (scope?.vertical === row.vertical && scope.status === 'active' && isPrimaryScope(scope)) return id;
  }
  return undefined;
}

export async function mintConnectorReconnect(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; connectionId: string; body: unknown; nowMs?: number },
  options: ConnectUrlRelayOptions,
): Promise<ConnectUrlRelayResult> {
  const body = connectorReconnectRequest.safeParse(input.body);
  if (!body.success) throw new ConnectUrlRelayError('a reconnect names who asked for it (requestedBy) and the page to come back to (returnPath)', 400);
  const id = connectionIdSchema.safeParse(input.connectionId);
  // `listConnections` leaves revoked rows out: a disconnected one is connected anew, never renewed.
  const row = id.success ? (await host.admin.listConnections(actor, { tenantId: input.tenantId })).find((r) => r.id === id.data) : undefined;
  if (!row) throw new ConnectUrlRelayError('unknown connection', 404);
  if (row.ownerScopeId !== null) throw new ConnectUrlRelayError("this connection is the app's own: connect it again from inside the app", 409);
  // An account is what the callback tells a renewal from a new connection by.
  if (!isVerticalConnectorProvider(row.provider) || !connectorOAuthLapsed(row) || row.externalAccountRef === null) {
    throw new ConnectUrlRelayError("this connection's sign-in has not ended, so there is nothing to connect again", 409);
  }
  const scopeId = await heldScopeOf(host, actor, row);
  if (!scopeId) {
    throw new ConnectUrlRelayError('this connection is used by no running install of its app, so there is nothing to renew: connect it from inside the app', 409);
  }
  return mintConnectRound(
    host,
    actor,
    {
      tenantId: input.tenantId,
      scopeId,
      provider: row.provider,
      principal: body.data.requestedBy,
      renews: row.id,
      returnPath: body.data.returnPath,
      expiresAtMs: (input.nowMs ?? Date.now()) + TTL_MS,
    },
    options,
  );
}
