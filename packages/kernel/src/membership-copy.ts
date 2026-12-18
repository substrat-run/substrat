import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';

/**
 * K-82's rollback copy: while a switch keeps a host's directory as the store it returns to, a scope
 * whose roles are its own copies each person's scope roles there after every write, so that switching
 * off finds the directory deciding as the scope last decided.
 *
 * The copy is STATE, not a replay. It carries the person's roles as the scope holds them and the
 * position of the scope event that last recorded them (the id of the latest `membership.roles-changed`
 * on their `membership` entity, from the scope's floored mint). The directory applies it only when that
 * position is later than the one it holds for the person, so a copy delivered after a newer one changes
 * nothing. It asks no bound and applies no removal fence: the scope already decided, and the directory
 * only records the decision. A role carrying a key reserved to a system principal is still refused
 * (#2430), as at every door that seats a person's role.
 *
 * The roles land at the TENANT node, which is where a tenant-level mount holds a person's roles and
 * reads them back after switching off. Revoking a role there tombstones it (K-21) and raises no fence:
 * the removal's fence is the scope's, and a re-invite the scope admitted must survive the switch-off.
 */

/**
 * One row per (tenant, source scope, person): the latest position the directory applied. A table of
 * its own because a position belongs to no tuple: a copy that takes every role leaves no live row to
 * carry it. Interpolated into both adapters' directory DDL, so a dump carries it like every other
 * directory table.
 */
export const MEMBERSHIP_COPIES_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_membership_copies (
    tenant_id TEXT NOT NULL,
    scope_id  TEXT NOT NULL,
    principal TEXT NOT NULL,
    position  TEXT NOT NULL,
    PRIMARY KEY (tenant_id, scope_id, principal)
  );
`;

/** The table's name, as the DDL above spells it. */
export const MEMBERSHIP_COPIES_TABLE = '_substrat_membership_copies';

/** The position held for one person's copy. Binds tenant, scope, principal. */
export const MEMBERSHIP_COPY_POSITION_SQL = `
  SELECT position FROM _substrat_membership_copies WHERE tenant_id = ? AND scope_id = ? AND principal = ?
`;

/** Record the position a copy applied. Binds tenant, scope, principal, position. */
export const RECORD_MEMBERSHIP_COPY_SQL = `
  INSERT INTO _substrat_membership_copies (tenant_id, scope_id, principal, position) VALUES (?, ?, ?, ?)
  ON CONFLICT (tenant_id, scope_id, principal) DO UPDATE SET position = excluded.position
`;

/** One person's scope roles, copied from `scopeId` into its tenant's directory at `position`. */
export interface MembershipCopy {
  readonly tenantId: TenantId;
  /** The scope whose roles are its own, and that decided. */
  readonly scopeId: ScopeId;
  readonly principal: PrincipalId;
  /** Every scope role the person holds there now; empty when the scope took them all. */
  readonly roles: readonly string[];
  /** The id of the latest scope event recording the person's roles, from the scope's floored mint. */
  readonly position: string;
}

/**
 * What a copy did. `heldAt` is the position the directory already holds, at or after this copy's: a
 * stale or repeated copy, which changes nothing and is not an error. `unknownRole` and `reserved` are
 * refusals, and write nothing.
 */
export type MembershipCopyResult =
  | { readonly applied: true; readonly granted: readonly string[]; readonly revoked: readonly string[] }
  | { readonly applied: false; readonly heldAt: string }
  | { readonly applied: false; readonly unknownRole: string }
  | { readonly applied: false; readonly reserved: string };

/** Whether a copy at `position` is later than the one the directory holds (`null`: none yet). */
export function copyIsLater(held: string | null, position: string): boolean {
  return held === null || position > held;
}

/**
 * The tenant-node roles a copy gives and takes: what `roles` names that is not held, and what is held
 * that `roles` does not name. Sorted, so the admin row and the answer read the same on both adapters.
 */
export function membershipCopyPlan(held: Iterable<string>, roles: readonly string[]): { grant: string[]; revoke: string[] } {
  const have = new Set(held);
  const want = new Set(roles);
  return {
    grant: [...want].filter((r) => !have.has(r)).sort(),
    revoke: [...have].filter((r) => !want.has(r)).sort(),
  };
}

/** The role key a live tenant-node role tuple names, or null for any other tuple. */
export function tenantRoleKeyOf(relation: string, object: string, tenantId: string): string | null {
  return relation.startsWith('role:') && object === `tenant:${tenantId}` ? relation.slice('role:'.length) : null;
}
