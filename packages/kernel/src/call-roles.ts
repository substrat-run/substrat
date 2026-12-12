/**
 * D-96 (#3436): the roles a person holds for ONE call another app made for them.
 *
 * A plugin takes its people from the install of its host that called it. That install's answer
 * names the person's roles, which the plugin maps onto its own role keys and hands the scope with the
 * call (`ScopeDelegation.roles`). They are not seated: only the person's own sign-in seats roles
 * (K-63, as D-96 amends it). For this call the person passes a check a carried role's keys cover, as
 * a seated role would; everything else they hold (their seated roles, their grants) still counts.
 *
 * It widens only at the scope node, as a role seated there does, so a grant-scoped read still
 * answers `all` for a carried key (`inheritTupleTrust`). The call's ceiling and read-only hold are
 * applied in front of the checker, so they bound a carried key exactly as they bound a seated one.
 */
import {
  objectRef,
  type CheckSubject,
  type Node,
  type PermissionKey,
  type RoleDefinition,
} from '@substrat-run/contracts';
import type { PermissionChecker } from './permission-checker.js';
import { inheritTupleTrust } from './permission-eval.js';

type MaybePromise<T> = T | Promise<T>;

/**
 * Each carried role's keys in this scope, read from the scope's role definitions. A role it does not
 * define, or one held by a system principal (K-55), carries nothing: a person's door never seats one.
 */
export async function callRolesOf(
  roles: readonly string[],
  getRole: (key: string) => MaybePromise<RoleDefinition | undefined>,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const out = new Map<string, readonly string[]>();
  for (const key of roles) {
    const role = await getRole(key);
    if (role && role.holder !== 'system') out.set(key, role.permissions);
  }
  return out;
}

/**
 * `inner`, with `principal` also holding the keys of `roles` at `scopeId` for this call. `roles` is
 * read once, on the first decision that needs it. Every other subject and node is `inner`'s alone.
 */
export function withCallRoles(
  inner: PermissionChecker,
  call: { principal: string; scopeId: string },
  roles: () => Promise<ReadonlyMap<string, readonly string[]>>,
): PermissionChecker {
  let read: Promise<ReadonlyMap<string, readonly string[]>> | undefined;
  const carried = (subject: CheckSubject, node: Node): Promise<ReadonlyMap<string, readonly string[]>> | null =>
    subject.kind === 'principal' && subject.id === call.principal && node.scopeId === call.scopeId
      ? (read ??= roles())
      : null;
  const roleFor = (held: ReadonlyMap<string, readonly string[]>, permission: string): string | undefined =>
    [...held].find(([, keys]) => keys.includes(permission))?.[0];

  const wrapped: PermissionChecker = {
    check: async (subject, permission, node, entity) => {
      const decision = await inner.check(subject, permission, node, entity);
      const pending = decision.allowed ? null : carried(subject, node);
      if (!pending) return decision;
      const role = roleFor(await pending, permission);
      if (role === undefined) return decision;
      // A role expansion's shape, so the event's authorization names no grant (`grantRefFromProof`).
      const scope = objectRef.parse(`scope:${call.scopeId}`);
      return {
        allowed: true,
        proof: [
          { subject: objectRef.parse(`principal:${call.principal}`), relation: `role:${role}`, object: scope },
          { subject: objectRef.parse(`role:${role}`), relation: `granted:${permission}`, object: scope },
        ],
      };
    },
    covers: async (subject, required, node) => {
      const coverage = await inner.covers(subject, required, node);
      const pending = coverage.covered ? null : carried(subject, node);
      if (!pending) return coverage;
      const held = await pending;
      const missing = coverage.missing.filter((p) => roleFor(held, p) === undefined);
      return missing.length === 0
        ? { covered: true, missing: [] }
        : { covered: false, missing: missing as [PermissionKey, ...PermissionKey[]] };
    },
  };
  if (inner.holdings) {
    const holdings = inner.holdings.bind(inner);
    wrapped.holdings = async (subject, node) => {
      const held = await holdings(subject, node);
      const pending = carried(subject, node);
      if (!pending) return held;
      const roles = await pending;
      const keys = [...roles.values()].flat() as PermissionKey[];
      return {
        ...held,
        permissions: [...new Set([...held.permissions, ...keys])],
        roles: [...new Set([...held.roles, ...roles.keys()])],
      };
    };
  }
  if (inner.grantedEntities) wrapped.grantedEntities = inner.grantedEntities.bind(inner);
  return inheritTupleTrust(inner, wrapped);
}
