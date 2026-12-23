import { z } from 'zod';
import { entityRef, principalId, type EntityRef, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { DASHBOARD_CP_ACTOR } from './membership.js';

/**
 * Deleting a team, after the owner's delete commits.
 *
 * The route asks the control plane first, because only it knows whether the team still manages tenants,
 * and changes nothing here when that is refused. `dashboard/delete-team` then emits
 * `team.delete-requested` in the transaction that checks the owner and revokes the roster. The executor
 * below repeats the ask, which is a no-op by then, and ends the logins and this directory's tenant: the
 * route drains it once the apps are offline, and the team scope's sweeper repeats it until it lands. Marking only the
 * dashboard's own directory, as the route used to, left the platform's tenant `active` for good.
 *
 * A team deleted before this event existed has no such event, so nothing here ever touches it.
 */
export const TEAM_DELETE_REQUESTED = 'team.delete-requested';
export const TEAM_DELETION_EXECUTOR_ID = 'dashboard-team-deletion';

/**
 * How long the sweeper leaves a delete to the request that made it. That request takes the apps
 * offline through the team's own scope, which refuses once the tenant is `deleting`, so a pass that
 * landed in between would leave the remaining apps running with nothing to repeat them. Longer than
 * any delete takes; the request's own drain does not wait.
 */
export const TEAM_DELETION_SWEEP_HOLD_MS = 10 * 60_000;

/** The person is for the platform's admin log only; which team it is comes from the event's own envelope. */
export const teamDeleteRequestedPayload = z.object({ deletedBy: principalId });

export const teamEntity = (tenantId: TenantId): EntityRef => entityRef.parse({ entityType: 'team', entityId: tenantId });

/** What the executor asks of the shared control plane, through the team's own credential. */
export interface TeamDeletionPlane {
  getTenant(): Promise<unknown>;
  deleteTenant(): Promise<unknown>;
  listIdentityLinks(): Promise<readonly { principal: PrincipalId }[]>;
  unlinkIdentity(principal: PrincipalId): Promise<unknown>;
}

export function registerTeamDeletion(
  host: ScopeHost,
  deps: {
    plane(tenantId: TenantId, deletedBy: PrincipalId): TeamDeletionPlane;
    /** The team is gone on both sides: its scope needs no more sweeping. */
    finished(scopeId: ScopeId): Promise<void>;
    /** Whether to leave the event for a later pass. The sweeper's (`TEAM_DELETION_SWEEP_HOLD_MS`); the delete's own drain has none. */
    held?(occurredAt: string): boolean;
  },
): void {
  host.registerExecutor(
    TEAM_DELETION_EXECUTOR_ID,
    TEAM_DELETE_REQUESTED,
    async (admin, event) => {
      const { tenantId } = event;
      if (deps.held?.(event.occurredAt)) {
        throw new Error('the request that deleted this team may still be taking its apps offline');
      }
      const plane = deps.plane(tenantId, teamDeleteRequestedPayload.parse(event.payload).deletedBy);
      // A team that never reached the shared directory has nothing to end there. Any other refusal throws.
      if (await plane.getTenant()) {
        await plane.deleteTenant();
        for (const link of await plane.listIdentityLinks()) await plane.unlinkIdentity(link.principal);
      }
      for (const link of await admin.listIdentityLinks(DASHBOARD_CP_ACTOR, tenantId)) {
        await admin.unlinkIdentity(DASHBOARD_CP_ACTOR, tenantId, link.principal);
      }
      // Last: a team that is not active here is not drained, so this ends the retries.
      await admin.setTenantStatus(DASHBOARD_CP_ACTOR, tenantId, 'deleting');
      await deps.finished(event.scopeId);
    },
    // Until it has landed: a dead letter here is a tenant left running with nobody to ask again.
    { maxAttempts: Number.MAX_SAFE_INTEGER },
  );
}
