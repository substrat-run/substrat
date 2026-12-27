import type { Scope } from '@substrat-run/contracts';
import type { Api } from './api';

/**
 * Take one scope down for good. A fork releases its names and is deleted outright. A primary is
 * archived, then reaped:
 *
 * - archive comes first because the plane refuses it for an install another app is bound to
 *   (app-contracts §6), and a refused one must keep serving under its names;
 * - with `plan` (#4696, the digest `retirePlan` answered when the person confirmed), the archive and the
 *   reap are each refused if the family, a state or a name moved since, and the reap releases the names
 *   itself once its copy is whole, so a copy that fails leaves them bound. The reap is held to the plan
 *   the archive answered, which differs from the confirmed one only by that archive;
 * - without `plan` the names go before the reap, as a scope that still resolves one is never wiped.
 */
export async function retireScope(
  plane: Pick<Api, 'archiveScope' | 'unbindHostname' | 'reapScope' | 'deleteScope'>,
  scope: Pick<Scope, 'id' | 'tenantId' | 'forkedFrom'>,
  opts: { archived: boolean; hostnames: readonly string[]; plan?: string },
): Promise<void> {
  if (!scope.forkedFrom && opts.plan !== undefined) {
    let plan = opts.plan;
    if (!opts.archived) {
      const archived = await plane.archiveScope(scope.tenantId, scope.id, { backup: true, plan });
      if (!archived.plan) throw new Error('the control plane did not answer the plan this archive left; nothing more was done');
      plan = archived.plan;
    }
    await plane.reapScope(scope.tenantId, scope.id, { backup: true, plan, releaseNames: true });
    return;
  }
  if (!scope.forkedFrom && !opts.archived) await plane.archiveScope(scope.tenantId, scope.id, { backup: true });
  for (const h of opts.hostnames) await plane.unbindHostname(h);
  if (scope.forkedFrom) await plane.deleteScope(scope.tenantId, scope.id);
  else await plane.reapScope(scope.tenantId, scope.id);
}
