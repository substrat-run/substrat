import type { PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeFamily, ScopeHost } from '@substrat-run/kernel';
import { followingChildrenOf, namedChildren, pairOfScope } from '../../src/child-scopes.js';

/** A scope's parent and children as they are now, for a fixture that changes its script behind the platform's moves. */
export async function familyNow(host: Pick<ScopeHost, 'admin'>, staff: PlatformActorId, t: TenantId, s: ScopeId): Promise<ScopeFamily> {
  const scope = (await host.admin.getScopeRecord(staff, t, s))!;
  const parent = scope.parentScopeId ? await host.admin.getScopeRecord(staff, t, scope.parentScopeId) : undefined;
  return { ...(parent ? { parent: pairOfScope(parent) } : {}), children: namedChildren(await followingChildrenOf(host.admin, staff, t, s)) };
}

/** Puts a provisioned child where its parent runs, as its maker does before it makes it active. Nothing for any other scope. */
export async function besideParent(host: Pick<ScopeHost, 'admin'>, staff: PlatformActorId, t: TenantId, s: ScopeId): Promise<void> {
  const scope = (await host.admin.getScopeRecord(staff, t, s))!;
  const parent = scope.parentScopeId ? await host.admin.getScopeRecord(staff, t, scope.parentScopeId) : undefined;
  if (!parent) return;
  const family = await familyNow(host, staff, t, s);
  await host.admin.setScopeServingRef(staff, t, s, parent.servingRef ?? null, { family });
  if (parent.verticalVersionId) await host.admin.bindScopeVersion(staff, t, s, parent.verticalVersionId, { family });
}
