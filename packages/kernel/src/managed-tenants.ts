/**
 * A tenant that manages others (`provisionedByTenant`, D-80) is not deleted under them: they sign in
 * at its auth-servers (D-72) and are billed through it. So no tenant that is not deleted ever has a
 * deleted manager, and every write that could make one is refused:
 *
 * - a manager entering `deleting`, or being reaped, while it manages one that is not deleted;
 * - a tenant created under, or un-deleted under, a manager that is deleted.
 *
 * Both hosts judge these inside the unit that writes, so a tenant added while its manager is being
 * deleted is either seen by the delete or refused itself.
 */
import { substratError, type PlatformActorId, type Tenant, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

type ManagedRow = Pick<Tenant, 'slug' | 'name' | 'status'>;

/** The most managed tenants a refusal names; the rest are counted. */
const NAMED_MAX = 10;

const isDeleted = (t: Pick<Tenant, 'status'>): boolean => t.status === 'deleting' || t.status === 'reaped';

/** Refuse to delete or reap a tenant while any of `managed`, the tenants it provisioned, is not deleted. */
export function refuseWhileManaging(managed: readonly ManagedRow[], what: 'deleted' | 'reaped'): void {
  const left = managed.filter((t) => !isDeleted(t));
  if (left.length === 0) return;
  const named = left.slice(0, NAMED_MAX).map((t) => `${t.name} (${t.slug})`).join(', ');
  const more = left.length > NAMED_MAX ? ` and ${left.length - NAMED_MAX} more` : '';
  throw substratError(
    'conflict',
    `This tenant manages ${left.length === 1 ? 'a tenant that is' : `${left.length} tenants that are`} not deleted: ${named}${more}. ` +
      `They sign in and are billed through it, so it cannot be ${what} before them. ` +
      'Delete each of them first; handing them over to another team is not possible yet.',
  );
}

/** Refuse to create or un-delete a tenant whose manager is deleted. `manager` is its row, or undefined for a tenant nobody manages. */
export function refuseUnderDeletedManager(
  manager: Pick<Tenant, 'id' | 'status'> | undefined,
  tenantId: string,
  what: 'created' | 'un-deleted',
): void {
  if (!manager || !isDeleted(manager)) return;
  throw substratError('conflict', `tenant ${tenantId} cannot be ${what}: the tenant that manages it, ${manager.id}, is ${manager.status}`);
}

/**
 * `refuseWhileManaging` ahead of a reap's first wipe. `reapTenant` refuses too, but it runs last, once
 * the scopes are gone. The answer holds through the reap: under a deleting manager none is added.
 */
export async function assertReapLeavesNoneManaged(
  admin: Pick<HostAdmin, 'listTenants'>,
  actor: PlatformActorId,
  tenantId: TenantId,
): Promise<void> {
  refuseWhileManaging(await admin.listTenants(actor, { provisionedByTenant: tenantId }), 'reaped');
}
