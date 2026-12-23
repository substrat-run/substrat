import { LIST_PAGE_MAX, type HostnameBinding, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

/**
 * Release every hostname bound to a scope that is ending, each with its own `unbindHostname` admin
 * row. Idempotent: a retry after a failure releases what is left. It runs before the scope's row
 * turns `reaped` or goes, since nothing visits the scope again after that.
 *
 * `beforeUnbind` sees each binding while its row still stands: what the row alone names (a custom
 * domain's object at the edge) is removed there, and a throw keeps the row for the retry.
 */
export async function releaseScopeHostnames(
  admin: Pick<HostAdmin, 'listHostnames' | 'unbindHostname'>,
  actor: PlatformActorId,
  scope: Pick<Scope, 'tenantId' | 'id'>,
  beforeUnbind?: (binding: HostnameBinding) => Promise<void>,
): Promise<void> {
  // Every page: an unbind deletes the row, so each read starts again from the first hostname left.
  // A row still listed after its unbind would loop forever, so it refuses instead.
  const unbound = new Set<string>();
  for (;;) {
    const page = await admin.listHostnames(actor, { tenantId: scope.tenantId, scopeId: scope.id, limit: LIST_PAGE_MAX });
    if (page.length === 0) return;
    for (const binding of page) {
      const { hostname } = binding;
      if (unbound.has(hostname)) throw new Error(`hostname '${hostname}' is still bound after its unbind`);
      await beforeUnbind?.(binding);
      // Only while the row still names this scope: a name rebound elsewhere since the list stays bound.
      await admin.unbindHostname(actor, hostname, { tenantId: scope.tenantId, scopeId: scope.id });
      unbound.add(hostname);
    }
  }
}
