/**
 * App contracts step 5b: hand a target install the contract bindings to it as soon as the directory
 * records one, rather than at its next reconcile.
 *
 * The directory's `peer_bindings` row is the record (`contracts` set by the contract-bindings route).
 * The target's deployment holds the bound markers its peer door admits on, and every reconcile and
 * provision carries the whole list of live bindings to the scope (`switchCarryFor`), so the markers
 * converge on the record whatever happened in between. This is that reconcile, run once for the one
 * target, from the route that wrote the row, with the receipt the sweep would write for it.
 *
 * Convergent on failure: a target whose deployment cannot be reached or refuses is answered `pending`,
 * never as a failed binding. The row stands, the receipt still names the list last delivered, and the
 * sweep reconciles an install whose receipt names another list than the directory holds
 * (`provisionReconcileTarget`). So this is the fast path, and nothing depends on it.
 */
import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { reconcileOutcomeOf, reconcilePayloadFor, reconcileThenReassert, type ReconcileGatherAdmin, type SwitchCarryAdmin } from './reconcile.js';
import { versionReachedAt, type ScopeDeployment } from './scope-deployment.js';

/** What `seatContractTarget` reads and writes. */
export interface ContractTargetSeatDeps {
  admin: ReconcileGatherAdmin & SwitchCarryAdmin & Pick<HostAdmin, 'getScopeRecord' | 'verticalServing' | 'reassertSystemSwitches' | 'markScopeProvisioned'>;
  actor: PlatformActorId;
  /** The deployment that serves the scope, by the ladder every reconcile climbs. */
  deploymentFor: (scope: Scope) => Promise<ScopeDeployment | undefined>;
}

/**
 * Where a target's markers stand after the write. `applied`: its deployment converged them, with the
 * markers it wrote new and tombstoned. `pending`: they arrive with a later reconcile of the target:
 * - `no-deployment`: nothing serves the scope now;
 * - `predates`: its deployment answered without applying them (built before step 5b): its next version's;
 * - `failed`: the reconcile was refused or did not complete (`message` says how).
 */
export type ContractTargetSeat =
  | { scopeId: string; outcome: 'applied'; bound: number; unbound: number }
  | { scopeId: string; outcome: 'pending'; reason: 'no-deployment' | 'predates' | 'failed'; message?: string };

/** Reconcile one target of a contract binding, so its markers follow the directory now. Never throws. */
export async function seatContractTarget(
  deps: ContractTargetSeatDeps,
  node: { tenantId: TenantId; scopeId: ScopeId },
): Promise<ContractTargetSeat> {
  const { admin, actor } = deps;
  try {
    const scope = await admin.getScopeRecord(actor, node.tenantId, node.scopeId);
    if (!scope || !scope.vertical) return { scopeId: node.scopeId, outcome: 'pending', reason: 'no-deployment' };
    const reached = await deps.deploymentFor(scope);
    if (!reached) return { scopeId: node.scopeId, outcome: 'pending', reason: 'no-deployment' };
    const serving = reached.via === 'serving-script' ? await admin.verticalServing(actor, scope.vertical).catch(() => null) : null;
    const ranAs = versionReachedAt(reached.via, scope, serving);
    const payload = await reconcilePayloadFor(admin, actor, { tenantId: scope.tenantId, id: scope.id, vertical: scope.vertical }, ranAs);
    const result = await reconcileThenReassert(admin, actor, node, (carry) =>
      reached.client.reconcileInstance({
        ...node,
        entitlements: payload.entitlements as never,
        identityLinks: payload.identityLinks as never,
        connectionGrants: payload.connectionGrants as never,
        connectionKeys: payload.connectionKeys as never,
        ...(payload.entityGrants ? { entityGrants: payload.entityGrants } : {}),
        // As the provision route: a vertical with no owner of record still seats what its version declares.
        ownerless: 'seat',
        ...carry,
      }),
    );
    // As the provision route and the sweep write it (#1172), so neither does the same reconcile again.
    if (ranAs) await admin.markScopeProvisioned(actor, node.tenantId, node.scopeId, ranAs, reconcileOutcomeOf(payload.entityGrants, result));
    return result.contractBindings
      ? { scopeId: node.scopeId, outcome: 'applied', ...result.contractBindings }
      : { scopeId: node.scopeId, outcome: 'pending', reason: 'predates' };
  } catch (e) {
    return { scopeId: node.scopeId, outcome: 'pending', reason: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
}
