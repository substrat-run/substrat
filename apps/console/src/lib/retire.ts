import type { Scope } from '@substrat-run/contracts';
import type { RetirePlan } from '@substrat-run/control-plane-api/browser';
import type { Api } from './api';

/**
 * Take one scope down for good, held to the plan the person confirmed (#4696, what `retirePlan`
 * answered). Every path here sends or checks it: the console has no retirement that skips the check.
 *
 * - A primary is archived, then reaped. The archive comes first because the plane refuses it for an
 *   install another app is bound to (app-contracts §6), and a refused one must keep serving under its
 *   names. Each is refused if the family, a state or a name moved since the confirmation, and the reap
 *   releases the names itself once its copy is whole, so a copy that fails leaves them bound. The reap
 *   is held to the plan the archive answered, which differs from the confirmed one only by that archive.
 * - A fork's delete has no plan on the plane, so the plan is read again here first and a moved one
 *   refuses before a name is released. That check is the console's, made before the delete and not
 *   under it, so a change in between is not seen.
 */
export async function retireScope(
  plane: Pick<Api, 'archiveScope' | 'unbindHostname' | 'reapScope' | 'deleteScope' | 'retirePlan'>,
  scope: Pick<Scope, 'id' | 'tenantId' | 'forkedFrom'>,
  opts: { archived: boolean; plan: RetirePlan },
): Promise<void> {
  if (scope.forkedFrom) {
    const now = await plane.retirePlan(scope.tenantId, scope.id);
    if (now.plan !== opts.plan.plan) throw new Error('this app changed after the plan was confirmed — nothing was done; review the current plan and confirm again');
    for (const h of now.hostnames) await plane.unbindHostname(h.hostname);
    await plane.deleteScope(scope.tenantId, scope.id);
    return;
  }
  let plan = opts.plan;
  if (!opts.archived) {
    const archived = await plane.archiveScope(scope.tenantId, scope.id, { backup: true, plan });
    if (!archived.plan) throw new Error('the control plane did not answer the plan this archive left; nothing more was done');
    plan = archived.plan;
  }
  await plane.reapScope(scope.tenantId, scope.id, { backup: true, plan, releaseNames: true });
}
