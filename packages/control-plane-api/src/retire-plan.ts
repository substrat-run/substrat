import { LIST_PAGE_MAX, type PlatformActorId, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { unreapedChildrenOf } from './child-scopes.js';

/**
 * #4696: what a person confirms before a scope is retired, and what the server compares with it.
 *
 * The plan is the scope's family as the reap sees it (its unreaped children and itself), each
 * member's lifecycle state, and every name bound to any of them. `plan` is a digest of exactly
 * that, so a client sends back the one string it was shown and the server reads the family again.
 * A different digest means something changed after the confirmation: a member came or went, a
 * status or archive moved, a name was bound or released. The action is then refused before it
 * touches anything, and the person confirms the new plan.
 *
 * The state is what the record carries: status, when it was archived and from what, and whether it
 * is a fork. A scope that leaves a status and comes back to it without an archive (a suspend and
 * an unsuspend) reads the same; nothing on the record counts those.
 */
export interface RetirePlan {
  plan: string;
  family: RetirePlanMember[];
  hostnames: { scopeId: ScopeId; hostname: string }[];
}

export interface RetirePlanMember {
  scopeId: ScopeId;
  status: Scope['status'];
  archivedAt: string | null;
  archivedFromStatus: Scope['status'] | null;
  forkedFrom: ScopeId | null;
}

/** The plan of `scope`'s retirement as the directory holds it now. */
export async function retirePlanOf(
  admin: Pick<HostAdmin, 'listScopes' | 'listHostnames'>,
  actor: PlatformActorId,
  scope: Scope,
): Promise<RetirePlan> {
  const members = [...(await unreapedChildrenOf(admin, actor, scope.tenantId, scope.id)), scope];
  const family = members
    .map((m) => ({
      scopeId: m.id,
      status: m.status,
      archivedAt: m.archivedAt,
      archivedFromStatus: m.archivedFromStatus ?? null,
      forkedFrom: m.forkedFrom,
    }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
  const hostnames: RetirePlan['hostnames'] = [];
  for (const m of family) {
    for (let cursor: string | undefined; ; ) {
      const page = await admin.listHostnames(actor, { tenantId: scope.tenantId, scopeId: m.scopeId, limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
      for (const b of page) hostnames.push({ scopeId: m.scopeId, hostname: b.hostname.toLowerCase() });
      if (page.length < LIST_PAGE_MAX) break;
      cursor = page[page.length - 1]!.hostname;
    }
  }
  hostnames.sort((a, b) => (a.scopeId === b.scopeId ? (a.hostname < b.hostname ? -1 : 1) : a.scopeId < b.scopeId ? -1 : 1));
  const bytes = new TextEncoder().encode(JSON.stringify({ family, hostnames }));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return { plan: [...digest].map((x) => x.toString(16).padStart(2, '0')).join(''), family, hostnames };
}

/** The sentence a refusal carries when the plan moved, the same for every action it guards. */
export const PLAN_CHANGED =
  'this app changed after the plan was confirmed (a member, its state or its names) — nothing was done; review the current plan and confirm again';

/** Whether `confirmed` is still the plan; null when `scopeId` is unknown. */
export async function planStillHolds(
  admin: Pick<HostAdmin, 'getScopeRecord' | 'listScopes' | 'listHostnames'>,
  actor: PlatformActorId,
  tenantId: TenantId,
  scopeId: ScopeId,
  confirmed: string,
): Promise<boolean | null> {
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (!scope) return null;
  return (await retirePlanOf(admin, actor, scope)).plan === confirmed;
}
