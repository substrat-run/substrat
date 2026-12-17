/**
 * Phase 1 of the dashboard directory's retirement (#1343): the staff walk that brings every
 * active team's dashboard scope to the permissions its directory holds.
 *
 * Scope-local permissions are one-way per scope. A scope that has received a projection reads
 * its permissions from its own storage, so a revocation reaches it only through another
 * projection. Turning the flag off is not a rollback; re-running this walk is
 * (`docs/briefs/dashboard-control-plane-retirement.md`, phase 1). A dashboard team's directory
 * lists one scope, its dashboard scope, so each team is one projection.
 *
 * With `SCOPE_LOCAL_PERMISSIONS` off the host projects nothing: `reconcileTenantProjection`
 * returns without reaching a scope. Counting those teams as converged would be the one answer
 * this walk must never give, so with the flag off it answers that it is off and walks nobody.
 * It does not say that nothing is stale: the flag does not take a scope back to the directory, so a
 * scope projected while it was on keeps reading its stored copy, and only a projection reaches it.
 */

/** One team the walk may reach: its id, and whether it is active. */
export interface ReconcileTeam {
  readonly id: string;
  readonly status: string;
}

export interface ProjectionReconcileDeps {
  /** Whether this deployment projects permissions into its scopes (`SCOPE_LOCAL_PERMISSIONS`). */
  readonly enabled: boolean;
  /** A page of teams, oldest id first, after `cursor`. */
  teams(page: { limit: number; cursor?: string }): Promise<readonly ReconcileTeam[]>;
  /** Re-project one team's permissions into its scopes. Throws when a scope did not converge. */
  reconcile(teamId: string): Promise<void>;
}

export type ProjectionReconcileAnswer =
  | { enabled: false; reason: string }
  | {
      enabled: true;
      /** Active teams projected again, and how many of them converged. */
      reconciled: number;
      converged: number;
      /** Teams not active (deleting, suspended…), which are left alone. */
      inactive: number;
      /** The teams that did not converge, each with the host's reason, to be reconciled again. */
      failed: { teamId: string; detail: string }[];
      /** The cursor of the next page, or null when this page was the last. */
      nextCursor: string | null;
    };

export const PROJECTION_RECONCILE_OFF =
  'scope-local permissions are off in this deployment, so it projects nothing and this walk can repair nothing. ' +
  'A scope projected while they were on still reads its stored copy, and stops receiving revocations, until they are on again and this walk is re-run';

/** One page of the walk. Teams are reconciled one at a time: each is a write into a scope. */
export async function reconcileProjections(
  deps: ProjectionReconcileDeps,
  page: { limit: number; cursor?: string },
): Promise<ProjectionReconcileAnswer> {
  if (!deps.enabled) return { enabled: false, reason: PROJECTION_RECONCILE_OFF };
  const teams = await deps.teams(page);
  let converged = 0;
  let inactive = 0;
  const failed: { teamId: string; detail: string }[] = [];
  for (const team of teams) {
    if (team.status !== 'active') {
      inactive++;
      continue;
    }
    try {
      await deps.reconcile(team.id);
      converged++;
    } catch (err) {
      failed.push({ teamId: team.id, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    enabled: true,
    reconciled: converged + failed.length,
    converged,
    inactive,
    failed,
    nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null,
  };
}
