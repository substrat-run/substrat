import type { Scope } from '@substrat-run/contracts';
import type { Api } from './api';

/**
 * Take one scope down for good. A fork releases its names and is deleted outright. A primary is
 * archived, then releases its names, then is reaped:
 *
 * - archive comes first because the plane refuses it for an install another app is bound to
 *   (app-contracts §6), and a refused one must keep serving under its names;
 * - the names go before the reap because a scope that still resolves one is never wiped.
 */
export async function retireScope(
  plane: Pick<Api, 'archiveScope' | 'unbindHostname' | 'reapScope' | 'deleteScope'>,
  scope: Pick<Scope, 'id' | 'tenantId' | 'forkedFrom'>,
  opts: { archived: boolean; hostnames: readonly string[] },
): Promise<void> {
  if (!scope.forkedFrom && !opts.archived) await plane.archiveScope(scope.tenantId, scope.id, { backup: true });
  for (const h of opts.hostnames) await plane.unbindHostname(h);
  if (scope.forkedFrom) await plane.deleteScope(scope.tenantId, scope.id);
  else await plane.reapScope(scope.tenantId, scope.id);
}
