/**
 * K-69 (no scheduled walk over tenants), rfc/tenant-scale.md §7.5: the warm-up after a promote.
 *
 * A promote's provision reconcile is applied on each scope's next wake (`provision-reconcile-intent.ts`).
 * Left to that alone, the first request a person makes to an active scope after a promote pays for
 * the scope's migration pass and its ask. The warm-up wakes the installs that are in use before a
 * person does: once per promote, the control plane lists the vertical's installs still behind on
 * what they run, leaves out the ones the stale-scopes report calls `idle` (no routed request in its
 * idle window, 30 days by default), and wakes each of the rest once, a batch at a time, from an
 * object of the vertical's own (`ReconcileWarmupDO` in the control plane), each batch arming the
 * next from its alarm. That is the self-kick chain K-69 names as one of its two options; #3367 closed
 * with delivery on the brokers rather than on Queues, so the chain needs no binding beyond its object.
 *
 * Waking is the scope's own drain object's kick: its drain pulls the scope's intents, the pull runs
 * the migration pass, the pass writes the reconcile ask, and the same drain reconciles it with the
 * on-wake handler's rule, reach and receipt. So the warm-up decides only WHO is woken, and adds no
 * path the parity reading would have to tell apart: a warmed install's receipt is the wake's.
 *
 * An idle install is left to its own next wake, which is the point of K-69 (D-79: a tenant at rest
 * costs storage only). When the report cannot say who is idle (no report on this control plane, no
 * take on record that judged `idle`, or more idle findings than one read holds), nothing is warmed and
 * the plan says why: the wake and the batched pass still reach every install, so a skipped warm-up
 * costs latency only. An empty idle list is read as "nobody is idle" only after a judged take: a
 * report writes `idle` findings only when the request rollup covers the whole window, and keeps them
 * across later takes that could not judge, so one judged take on record is enough.
 */
import {
  STALE_SCOPES_LIMIT_MAX,
  isPrimaryScope,
  contractsToInstalls,
  entitlementsOfTenants,
  provisionReconcileTarget,
  type HostAdmin,
  type ServingPointer,
} from '@substrat-run/kernel';
import type { PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';

/** How many installs one link of the chain wakes. Each is one call to the install's drain object. */
export const RECONCILE_WARMUP_BATCH = 50;

/** How long one link waits before the next, so a warm-up spreads its drains instead of bursting them. */
export const RECONCILE_WARMUP_GAP_MS = 1_000;

/**
 * `PROVISION_RECONCILE_WARMUP`: `on` starts a warm-up after each promote that serves a version on
 * prod. Unset, the default, or any other value: off, and a promote's installs are reconciled as
 * before, on their own next wake and by the batched pass.
 */
export function reconcileWarmupEnabled(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === 'on';
}

/** One install the warm-up wakes. */
export interface ReconcileWarmupTarget {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/** Who one warm-up wakes, and who it leaves to their own next wake. */
export interface ReconcileWarmupPlan {
  /** The installs to wake, ordered by scope id. */
  targets: ReconcileWarmupTarget[];
  /** Installs behind on what they run that the stale-scopes report calls idle: left to their own wake. */
  idle: number;
  /** Why nothing is warmed, when the plan cannot tell an active install from an idle one. */
  skipped?: string;
}

/**
 * The warm-up's targets for `vertical`: its active, primary installs whose provision receipt is
 * behind the version each runs (`provisionReconcileTarget`, the rule both reconciles judge by), less
 * the ones the latest stale-scopes report lists `idle`. Read from the directory; nothing is woken.
 */
export async function reconcileWarmupPlan(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing' | 'listStaleScopes' | 'listStaleScopeTakes'> & Partial<Pick<HostAdmin, 'contractBindingTargets' | 'fleetEntitlements'>>,
  actor: PlatformActorId,
  vertical: string,
): Promise<ReconcileWarmupPlan> {
  if (!admin.listStaleScopes || !admin.listStaleScopeTakes) {
    return { targets: [], idle: 0, skipped: 'this control plane keeps no stale-scopes report, so it cannot tell an idle install' };
  }
  const takes = await admin.listStaleScopeTakes(actor);
  if (!takes.some((take) => take.idleJudged === true)) {
    return { targets: [], idle: 0, skipped: 'no stale-scopes report on record has judged idle yet, so an empty idle list says nothing' };
  }
  const idleRows = await admin.listStaleScopes(actor, { finding: 'idle', limit: STALE_SCOPES_LIMIT_MAX });
  if (idleRows.length >= STALE_SCOPES_LIMIT_MAX) {
    return { targets: [], idle: 0, skipped: `the stale-scopes report lists ${STALE_SCOPES_LIMIT_MAX} or more idle scopes, more than one read holds` };
  }
  const idle = new Set(idleRows.filter((row) => row.vertical === vertical).map((row) => row.scopeId as string));
  const [scopes, state, contractsTo, entitlementsOf] = await Promise.all([
    admin.listScopes(actor, { vertical, status: 'active', unsettled: 'reconcile warm-up (an install being added reconciles itself)' }),
    admin.verticalServing(actor, vertical),
    contractsToInstalls(admin, actor),
    entitlementsOfTenants(admin, actor),
  ]);
  const serving: ServingPointer | null = state
    ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
    : null;
  const behind = scopes.filter((s) => isPrimaryScope(s) && provisionReconcileTarget(s, serving, contractsTo && (contractsTo.get(s.id) ?? []), entitlementsOf && (entitlementsOf.get(s.tenantId) ?? [])) !== null);
  const targets = behind
    .filter((s) => !idle.has(s.id))
    .map((s) => ({ tenantId: s.tenantId, scopeId: s.id }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
  return { targets, idle: behind.length - targets.length };
}
