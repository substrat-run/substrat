import type { ConnectionId, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from './scope-host.js';

// The runtime's timers, called bare (workerd throws `Illegal invocation` on `obj.setTimeout(…)`).
declare const setTimeout: (fn: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

/**
 * What is about to stop acting (#4315, source-item-presign.md §5.8): one connection revoked, every
 * connection of a team that is being deleted, or what the team's connections do for one scope that is
 * being archived (an app's uninstall). Handed to {@link BeforeConnectionsEnd} while the credential is
 * still stored and the team still active, which is the last moment anything can still be done as the
 * connection.
 */
export interface ConnectionsEnding {
  tenantId: TenantId;
  /** The one connection being revoked. Absent: every live connection of the tenant. */
  connectionId?: ConnectionId;
  /** Only what the connections do for this scope, which is being archived. Absent: everything. */
  scopeId?: ScopeId;
}

/**
 * A host option: work to do as a connection just before it ends. Today that is the platform's abort
 * of the open uploads it started in the customer's storage (§5.8). A host calls it before a revoke,
 * before a team turns `deleting`, and before a scope is archived, outside any storage transaction,
 * and through {@link beforeConnectionsEnd}: bounded in time, and never able to hold up or undo the
 * change that follows. Handed the host itself, so the work can read and write as any host caller.
 */
export type BeforeConnectionsEnd = (ending: ConnectionsEnding, host: ScopeHost) => Promise<void>;

/** The longest a revoke, a team's delete or a scope's archive waits for {@link BeforeConnectionsEnd}. */
export const BEFORE_CONNECTIONS_END_MS = 15_000;

/**
 * Run `hook` for `ending`, waiting at most `ms`. A throw is swallowed and a hook still running past
 * `ms` is left to finish on its own: the revoke must take effect at once for a leaked credential.
 */
export async function beforeConnectionsEnd(
  hook: BeforeConnectionsEnd | undefined,
  ending: ConnectionsEnding,
  host: ScopeHost,
  ms: number = BEFORE_CONNECTIONS_END_MS,
): Promise<void> {
  if (!hook) return;
  let timer: unknown;
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => hook(ending, host))
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
