import type { PlatformActorId, SourceBuildService, TenantId } from '@substrat-run/contracts';
import { tenantReapDueAt, type HostAdmin } from '@substrat-run/kernel';

/**
 * #4379: the end of a tenant's own studio workspace, the last step of the tenant's end.
 *
 * A reaped scope's workspace goes inside that scope's reap (D-94, `reapedWorkspaceOf`). The team's own
 * workspace — every project the team built in the studio, its hosted repositories, sandboxes, chats and
 * build records — is not any scope's, so it goes once the tenant itself is `reaped`: terminal, every
 * scope's data already gone, never restorable. Never at `deleting`, which an un-delete still undoes.
 *
 * It is one row on the tenant's due-work object (kind `studio`), armed BEFORE the tenant can end: with
 * every `tenant` reap row (the directory and the pass hand both over together) and by a staff reap ahead
 * of its last step. A row that cannot be armed stops that reap, which is retried; so a tenant is never
 * reaped with nothing left to remove its workspace. The row then runs {@link endTenantStudio} until it
 * says `done`:
 *
 * - The studio is asked only once the tenant reads `reaped`. Still `deleting`: looked at again later.
 *   Active or suspended (un-deleted) or unknown: nothing to do, and a later delete arms it again.
 * - The builder checks for itself that the tenant is reaped, and refuses while a turn or a build runs.
 *   A refusal, an error, a builder without the route or one that cannot be reached is a retry, on the
 *   object's back-off: never `done`. So a missing builder neither blocks the reap nor reads as removed.
 * - A control plane given no build service keeps no studio workspace: `done`.
 *
 * What it deletes cannot be undone. Each project's conversation record is marked, and deleted 30 days
 * later by the studio's daily purge (record-retention.ts). A team's own GitHub repository is never
 * deleted.
 */
export type TenantStudioRun = 'done' | 'retry' | { at: number };

/** How long a row waits for a tenant still `deleting` whose reap is already due, or has no due time. */
export const TENANT_STUDIO_RECHECK_MS = 15 * 60_000;

export interface TenantStudioEndDeps {
  admin: Pick<HostAdmin, 'getTenant'>;
  actor: PlatformActorId;
  studio: SourceBuildService['tenantWorkspace'];
  /** `TENANT_RETENTION_DAYS`, when set: a deleting tenant's row waits until its reap is due. */
  retentionDays?: number;
}

export async function endTenantStudio(deps: TenantStudioEndDeps, tenantId: TenantId, nowMs: number): Promise<TenantStudioRun> {
  if (!deps.studio) return 'done';
  const tenant = await deps.admin.getTenant(deps.actor, tenantId);
  if (!tenant || tenant.status === 'active' || tenant.status === 'suspended') {
    console.log(JSON.stringify({ event: 'studio.tenant-workspace.kept', tenantId, status: tenant?.status ?? null }));
    return 'done';
  }
  if (tenant.status === 'deleting') {
    const due = tenantReapDueAt(tenant, deps.retentionDays);
    const dueMs = due === null ? 0 : Date.parse(due);
    return { at: Math.max(dueMs, nowMs + TENANT_STUDIO_RECHECK_MS) };
  }
  try {
    await deps.studio.remove(tenantId);
  } catch (e) {
    console.warn(JSON.stringify({ event: 'studio.tenant-workspace.unremoved', tenantId, reason: e instanceof Error ? e.message : String(e) }));
    return 'retry';
  }
  console.log(JSON.stringify({ event: 'studio.tenant-workspace.removed', tenantId }));
  return 'done';
}

/** Arms a tenant's `studio` row (above) before its reap's last step. Throws when it cannot, which stops the reap. */
export interface TenantStudioEnd {
  arm(tenantId: TenantId): Promise<void>;
}
