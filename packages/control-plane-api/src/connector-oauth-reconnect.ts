import type { ScopeHost } from '@substrat-run/kernel';
import {
  connectionId as connectionIdSchema,
  isVerticalConnectorProvider,
  scopeId as scopeIdSchema,
  z,
  type ConnectUrlRelayResult,
  type PlatformActorId,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectUrlRelayError, mintConnectRound, type ConnectUrlRelayOptions } from './connect-url.js';
import { connectorOAuthLapsed } from './connector-oauth.js';

/**
 * Connect an app-defined connector's lapsed sign-in again, asked for from the dashboard (#4806).
 *
 * The round is the one the app starts (`mintConnectRound`), with one thing added to its signed state: the
 * connection it renews. The callback stores the new token on that connection when the provider names the
 * account it already holds, and stores nothing otherwise, so this door never makes a connection.
 *
 * Only the tenant's connections. A scope's own is changed by that scope alone (#2732), so it is connected
 * again from inside the app, as before.
 */
export const connectorReconnectRequest = z.object({
  /** A scope of the connection's app: what the round reads the app's serving version through. */
  scopeId: scopeIdSchema,
  /** The person whose permission-checked act asked for it. */
  requestedBy: z.string().min(1),
});

/** The person who pressed the button is about to click through: the in-session round's own ceiling. */
const TTL_MS = 900_000;

export async function mintConnectorReconnect(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; connectionId: string; body: unknown; nowMs?: number },
  options: ConnectUrlRelayOptions,
): Promise<ConnectUrlRelayResult> {
  const body = connectorReconnectRequest.safeParse(input.body);
  if (!body.success) throw new ConnectUrlRelayError('a reconnect names a scopeId and who asked for it (requestedBy)', 400);
  const id = connectionIdSchema.safeParse(input.connectionId);
  // `listConnections` leaves revoked rows out: a disconnected one is connected anew, never renewed.
  const row = id.success ? (await host.admin.listConnections(actor, { tenantId: input.tenantId })).find((r) => r.id === id.data) : undefined;
  if (!row) throw new ConnectUrlRelayError('unknown connection', 404);
  if (row.ownerScopeId !== null) throw new ConnectUrlRelayError("this connection is the app's own: connect it again from inside the app", 409);
  // An account is what the callback tells a renewal from a new connection by.
  if (!isVerticalConnectorProvider(row.provider) || !connectorOAuthLapsed(row) || row.externalAccountRef === null) {
    throw new ConnectUrlRelayError("this connection's sign-in has not ended, so there is nothing to connect again", 409);
  }
  const scope = await host.admin.getScopeRecord(actor, input.tenantId, body.data.scopeId);
  if (scope?.vertical !== row.vertical) throw new ConnectUrlRelayError("that scope is not one of this connection's app", 404);
  return mintConnectRound(
    host,
    actor,
    {
      tenantId: input.tenantId,
      scopeId: body.data.scopeId,
      provider: row.provider,
      principal: body.data.requestedBy,
      renews: row.id,
      expiresAtMs: (input.nowMs ?? Date.now()) + TTL_MS,
    },
    options,
  );
}
