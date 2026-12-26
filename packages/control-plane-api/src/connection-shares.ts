import { binderOf, ConnectorRevokeUnsupported, declaredLandingFor, isPrimaryScope, type ConnectionLandingOptionsInput, type ScopeHost } from '@substrat-run/kernel';
import {
  CONNECTION_SHARES_KEY,
  CONNECTION_SHARES_MAX,
  connectionShares,
  instant,
  permissionKey,
  type Connection,
  type ConnectionShares,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectionRelayError, PREVIEW_CONNECTIONS_REFUSAL } from './connection-relay.js';

/**
 * #4823 (D-99): one account, connected once by the tenant, used by the scopes its holder names.
 *
 * A TENANT connection carries a share list: the scopes, one by one, that may bind it through their
 * own `on-request` landing, each with its own options, exactly as a scope binds its own connection
 * (#2732). Nothing is implicit: a new scope is on no list, and a scope off the list is answered by
 * every relay as if the connection did not exist. Both sides agree before anything lands: the holder
 * puts the scope on the list here, and someone holding the scope's own key binds it there.
 *
 * - **Offered by its holder alone.** `sharedBy` must be the person who connected it (`createdBy`):
 *   holding the integrations key somewhere in the tenant is not enough to hand a colleague's login to
 *   another scope. Only the tenant's own connection, live, to a primary, active scope of its app.
 * - **Taken back by anyone the caller permits, at once.** The scope comes off the list FIRST, so no
 *   new bind can start; then the key its binding records is taken back in that scope and the binding
 *   is dropped. What it landed stays. A failure part-way leaves it off the list, and a repeat finishes.
 * - **Ended with the connection.** The list is connector state, which the connection's revoke deletes.
 * - **Audited**: every change is a `shareConnectionScope` row naming the connection, the scope and the
 *   person who asked. Each landing is already the scope's own invocation, under the connection's grant.
 *
 * An `every-install` landing is unchanged: the connector pass binds the tenant's connections into every
 * install as before, list or none.
 */

/** The tenant's connection `connectionId`, live; anything else is unknown. */
async function tenantConnection(host: ScopeHost, actor: PlatformActorId, input: { tenantId: TenantId; connectionId: string }): Promise<Connection> {
  const connection = (await host.admin.listConnections(actor, { tenantId: input.tenantId })).find((c) => c.id === input.connectionId);
  if (!connection) throw new ConnectionRelayError('unknown connection', 404);
  if (connection.ownerScopeId !== null) {
    throw new ConnectionRelayError(`connection ${connection.id} is scope ${connection.ownerScopeId}'s own; only a connection of the tenant is shared`, 409);
  }
  return connection;
}

/** The stored list, or an empty one. A row that does not read as a list shares with nobody. */
async function storedShares(host: ScopeHost, connection: Pick<Connection, 'id' | 'tenantId'>): Promise<{ raw: unknown; shares: ConnectionShares }> {
  const raw = await host.admin.getConnectorState(connection.id, CONNECTION_SHARES_KEY, { tenantId: connection.tenantId });
  const parsed = connectionShares.safeParse(raw);
  return { raw, shares: parsed.success && parsed.data.connectionId === connection.id ? parsed.data : { connectionId: connection.id, scopes: [] } };
}

/** Move the list by compare-and-set, so two changes at once cannot drop one another. */
async function moveShares(host: ScopeHost, connection: Connection, change: (s: ConnectionShares) => ConnectionShares | null): Promise<ConnectionShares> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { raw, shares } = await storedShares(host, connection);
    const next = change(shares);
    if (next === null) return shares;
    if (await host.admin.swapConnectorState(connection.id, CONNECTION_SHARES_KEY, raw, connectionShares.parse(next), { tenantId: connection.tenantId })) return next;
  }
  throw new ConnectionRelayError(`the share list of connection ${connection.id} kept moving; ask again`, 503);
}

/**
 * D-99's rule: what another scope may do with a shared connection is its holder's decision alone, the
 * person who connected it. Sharing it (below) and letting a scope it is shared with upload to it
 * (`source-binding-mode.ts`) both ask this.
 */
export function isConnectionHolder(connection: Pick<Connection, 'createdBy'>, person: string): boolean {
  return person === connection.createdBy;
}

/** Whether `connection` is the tenant's and shared with `scopeId`. A scope's own connection never is. */
export async function sharedWithScope(host: ScopeHost, connection: Connection, scopeId: ScopeId | string): Promise<boolean> {
  if (connection.ownerScopeId !== null || connection.status === 'revoked') return false;
  return (await storedShares(host, connection)).shares.scopes.some((s) => s.scopeId === scopeId);
}

/** `GET /tenants/:t/connections/:id/shares`: the scopes the connection is shared with, for its tenant. */
export async function readConnectionShares(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; connectionId: string },
): Promise<ConnectionShares> {
  return (await storedShares(host, await tenantConnection(host, actor, input))).shares;
}

/** `PUT /tenants/:t/connections/:id/shares/:scopeId`: let one scope bind the connection. Idempotent. */
export async function shareConnectionScope(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; connectionId: string; scopeId: ScopeId; sharedBy: string },
): Promise<ConnectionShares> {
  const connection = await tenantConnection(host, actor, input);
  if (!isConnectionHolder(connection, input.sharedBy)) {
    throw new ConnectionRelayError(`only the person who connected ${connection.id} may share it with another app`, 403);
  }
  if (connection.status === 'revoked') throw new ConnectionRelayError('unknown connection', 404);
  const scope = await host.admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  if (!scope || scope.vertical !== connection.vertical) throw new ConnectionRelayError('unknown scope', 404);
  if (!isPrimaryScope(scope)) throw new ConnectionRelayError(PREVIEW_CONNECTIONS_REFUSAL, 403);
  if (scope.status !== 'active') throw new ConnectionRelayError(`scope ${scope.id} is ${scope.status}, not active`, 409);
  let added = false;
  const next = await moveShares(host, connection, (s) => {
    if (s.scopes.some((x) => x.scopeId === scope.id)) return null;
    if (s.scopes.length >= CONNECTION_SHARES_MAX) {
      throw new ConnectionRelayError(`connection ${connection.id} is shared with ${CONNECTION_SHARES_MAX} scopes, the most it may be`, 409);
    }
    added = true;
    return { ...s, scopes: [...s.scopes, { scopeId: scope.id, sharedBy: input.sharedBy, sharedAt: instant.parse(new Date().toISOString()) }] };
  });
  if (added) {
    await host.admin.recordConnectionShareChange(actor, {
      tenantId: connection.tenantId, scopeId: scope.id, connectionId: connection.id, provider: connection.provider, shared: true, requestedBy: input.sharedBy,
    });
  }
  return next;
}

/**
 * `DELETE /tenants/:t/connections/:id/shares/:scopeId`: end one scope's use of the connection. Off the
 * list first, then the binding's key and the binding, so nothing lands there from the moment it answers.
 * Idempotent: a scope already off the list still has a binding left by an earlier failure taken off.
 */
export async function unshareConnectionScope(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; connectionId: string; scopeId: ScopeId; unsharedBy?: string },
  options: { landings: ConnectionLandingOptionsInput },
): Promise<ConnectionShares & { unbound: boolean }> {
  const connection = await tenantConnection(host, actor, input);
  let removed = false;
  const next = await moveShares(host, connection, (s) => {
    if (!s.scopes.some((x) => x.scopeId === input.scopeId)) return null;
    removed = true;
    return { ...s, scopes: s.scopes.filter((x) => x.scopeId !== input.scopeId) };
  });
  const unbound = await endBinding(host, actor, connection, input.scopeId, input.unsharedBy, options.landings);
  if (removed || unbound) {
    await host.admin.recordConnectionShareChange(actor, {
      tenantId: connection.tenantId, scopeId: input.scopeId, connectionId: connection.id, provider: connection.provider, shared: false, unbound,
      ...(input.unsharedBy ? { requestedBy: input.unsharedBy } : {}),
    });
  }
  return { ...next, unbound };
}

/**
 * Take the scope's binding of `connection` off, key first. Left alone while the scope's running version
 * lands the provider in every install: that binding is the pass's, not the share's, and the pass would
 * only bind it again.
 */
async function endBinding(
  host: ScopeHost,
  actor: PlatformActorId,
  connection: Connection,
  scopeId: ScopeId,
  by: string | undefined,
  landings: ConnectionLandingOptionsInput,
): Promise<boolean> {
  const binder = binderOf(landings, connection);
  if (!binder) return false;
  const binding = (await binder.list(host, connection)).find((b) => b.scopeId === scopeId);
  if (!binding) return false;
  const scope = await host.admin.getScopeRecord(actor, connection.tenantId, scopeId);
  if (scope) {
    const declared = await declaredLandingFor(host.admin, actor, landings.read, scope, connection.provider);
    if ('landing' in declared && declared.landing.bind !== 'on-request') return false;
  }
  try {
    await host.admin.revokeFromConnection(actor, {
      connectionId: connection.id,
      permission: permissionKey.parse(binding.permission),
      node: { tenantId: connection.tenantId, scopeId },
      ...(by ? { revokedBy: by } : {}),
    });
  } catch (err) {
    if (err instanceof ConnectorRevokeUnsupported) throw new ConnectionRelayError(err.message, 503);
    throw err;
  }
  if (!binder.unbind) {
    throw new ConnectionRelayError(`the landing key was taken back, but '${connection.provider}' bindings cannot be removed`, 501);
  }
  await binder.unbind(host, connection, scopeId);
  return true;
}
