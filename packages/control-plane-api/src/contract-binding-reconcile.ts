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
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { reconcileNow, type ReconcileNowDeps } from './reconcile-now.js';

/** What `seatContractTarget` reads and writes. */
export type ContractTargetSeatDeps = ReconcileNowDeps;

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
  try {
    const result = await reconcileNow(deps, node);
    if (!result) return { scopeId: node.scopeId, outcome: 'pending', reason: 'no-deployment' };
    return result.contractBindings
      ? { scopeId: node.scopeId, outcome: 'applied', ...result.contractBindings }
      : { scopeId: node.scopeId, outcome: 'pending', reason: 'predates' };
  } catch (e) {
    return { scopeId: node.scopeId, outcome: 'pending', reason: 'failed', message: e instanceof Error ? e.message : String(e) };
  }
}
