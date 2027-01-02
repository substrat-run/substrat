/**
 * Child scopes above the seam (#2995, K-64). A child does not outlive its parent, and a hosted child's
 * bytes live in its vertical's deployment, which the coordinator's `reapScope` does not reach: every
 * path that reaps a parent reaps each child first, through the same sequence it reaps the parent with
 * (fence, delete in the deployment, then the directory's reap). The Durable Object host refuses a
 * parent's reap while a child is not reaped, before it wipes anything, and the directory refuses the
 * flip in its own unit, so a path that forgets this is refused rather than stranding a child.
 *
 * Crash-safe by order: a crash part-way leaves the parent archived over fewer children, and running
 * the same reap again finishes it.
 */
import type { PlatformActorId, Scope, ScopeId, ScopeStatus, TenantId } from '@substrat-run/contracts';
import type { FamilyChild, HostAdmin, ScopePair } from '@substrat-run/kernel';

/** Every status but `reaped`: the children a parent's reap must reap first. */
const UNREAPED: ScopeStatus[] = ['provisioning', 'active', 'suspended', 'archived'];
/**
 * K-64: the children that follow a parent onto another script. An archived child is on its way to
 * its reap, which reaches it on the script it was left on: that script is kept while a scope that is
 * not reaped is served from it (`environmentScriptDeleteRefusal`, and an earlier major's retirement).
 */
const FOLLOWING: ScopeStatus[] = ['provisioning', 'active', 'suspended'];
const PAGE = 100;

/** A scope's children that are not reaped yet, oldest first, read a page at a time. */
export function unreapedChildrenOf(
  admin: Pick<HostAdmin, 'listScopes'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
): Promise<Scope[]> {
  return childrenOf(admin, actor, tenantId, scopeId, UNREAPED);
}

/**
 * K-64: a scope's children that follow it onto another script (`FOLLOWING`), oldest first. A move
 * judges every one before anything moves, so one that is provisioning or suspended refuses it.
 */
export function followingChildrenOf(
  admin: Pick<HostAdmin, 'listScopes'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
): Promise<Scope[]> {
  return childrenOf(admin, actor, tenantId, scopeId, FOLLOWING);
}

/** What names the script a scope runs on, as it was read. */
export const pairOfScope = (scope: Pick<Scope, 'servingRef' | 'verticalVersionId'>): ScopePair =>
  ({ servingRef: scope.servingRef ?? null, verticalVersionId: scope.verticalVersionId ?? null });

/** A scope's children as a move of it names them (`ScopeFamily`). */
export const namedChildren = (children: readonly Scope[]): FamilyChild[] =>
  children.map((child) => ({ id: child.id, status: child.status, ...pairOfScope(child) }));

async function childrenOf(
  admin: Pick<HostAdmin, 'listScopes'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
  status: ScopeStatus[],
): Promise<Scope[]> {
  const children: Scope[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await admin.listScopes(actor, {
      tenantId,
      parentScopeId: scopeId,
      status,
      limit: PAGE,
      ...(cursor ? { cursor } : {}),
    });
    children.push(...page);
    if (page.length < PAGE) return children;
    cursor = page[page.length - 1]!.id;
  }
}

/**
 * The scopes of a tenant in the order a teardown reaps them: every child before any parent, each
 * group in the order given. One level deep (K-64 as built), so one pass orders them.
 */
export function childrenFirst<T extends { parentScopeId: string | null }>(scopes: readonly T[]): T[] {
  return [...scopes.filter((s) => s.parentScopeId !== null), ...scopes.filter((s) => s.parentScopeId === null)];
}
