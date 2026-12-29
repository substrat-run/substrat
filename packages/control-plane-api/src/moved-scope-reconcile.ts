/**
 * Reconcile a scope right after its route moved to another script.
 *
 * The copy it now runs in was read before the route changed, so it holds what the platform had sent the scope
 * by then: a removal sent since reached the copy it left. The write that moves the route clears the scope's
 * reconcile receipt (`scopeMoveSetSql`), so the scheduled reconcile finds it due whatever happens here. This is
 * that reconcile at once, and nothing depends on it.
 *
 * What a reconcile carries, in full: the tenant's entitlements, identity links and connection sealing keys, the
 * connection grants on one entity, the contract bindings, the modules and peers recorded off, and (`reconcileThenReassert`)
 * the connection grants taken back. An app that keeps no owner of record is seated without the identity links and
 * the sealing keys, and one that keeps a record and has none for the scope refuses the reconcile: a move into
 * either is told to staff, since no later pass carries what this one did not.
 *
 * A preview or a fork is reconciled by nothing (`isPrimaryScope`), a named environment's preview apart: only the
 * connection grants taken back are sent to its new copy.
 */
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { namedEnvironmentOf, reconcileEnvironmentScope, type EnvironmentScopeReconcileDeps } from './environment-reconcile.js';
import { reconcileNow, type ReconcileNowDeps } from './reconcile-now.js';
import { resendConnectionRevocations } from './reconcile.js';

export interface MovedScopeDeps extends ReconcileNowDeps, EnvironmentScopeReconcileDeps {
  admin: ReconcileNowDeps['admin'] & EnvironmentScopeReconcileDeps['admin'] & Pick<HostAdmin, 'recordOpsFailure'>;
}

/** How long one request spends reconciling the scopes it moved, however many they are. */
export const MOVED_RECONCILE_MS = 10_000;

/**
 * Run it for one scope, for `waitMs` at most. Never throws: the route has moved, and the receipt it cleared brings
 * the scheduled reconcile. A scope no scheduled reconcile reaches is told to staff when the time is up.
 */
export async function reconcileMovedScope(deps: MovedScopeDeps, node: { tenantId: TenantId; scopeId: ScopeId }, moveId: string, waitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = waitMs <= 0 || await Promise.race([
    reconcileAtOnce(deps, node, moveId).then(() => false),
    new Promise<true>((up) => { timer = setTimeout(() => up(true), waitMs); }),
  ]).finally(() => clearTimeout(timer));
  if (!late) return;
  const { admin, actor } = deps;
  console.warn('substrat: a moved scope was not reconciled within the move; the scheduled reconcile does it', { ...node, moveId });
  try {
    const scope = await admin.getScopeRecord(actor, node.tenantId, node.scopeId);
    if (!scope?.vertical || isPrimaryScope(scope) || await namedEnvironmentOf(admin, actor, scope)) return;
    await admin.recordOpsFailure({
      actor, operation: 'scope.move', stage: 'reconcile', tenantId: null, scopeId: node.scopeId, reference: moveId, status: 504,
      message: `scope ${node.scopeId} moved to another script and its copy there did not answer in time, so the connection grants taken back ` +
        'while it was being moved may still be held there. No scheduled reconcile reaches a preview or a fork',
    });
  } catch (err) {
    console.error('substrat: a moved scope was not reconciled, and staff could not be told', { ...node, moveId, err: err instanceof Error ? err.message : String(err) });
  }
}

async function reconcileAtOnce(deps: MovedScopeDeps, node: { tenantId: TenantId; scopeId: ScopeId }, moveId: string): Promise<void> {
  const { admin, actor } = deps;
  const tell = async (status: number, message: string): Promise<void> => {
    await admin.recordOpsFailure({
      actor, operation: 'scope.move', stage: 'reconcile', tenantId: null, scopeId: node.scopeId, reference: moveId,
      status, message,
    });
  };
  const resend = async (): Promise<void> => {
    const scope = await admin.getScopeRecord(actor, node.tenantId, node.scopeId);
    const reached = scope && await deps.deploymentFor(scope);
    if (reached) await resendConnectionRevocations(admin, actor, node, reached.client);
  };
  try {
    const scope = await admin.getScopeRecord(actor, node.tenantId, node.scopeId);
    if (!scope?.vertical) return;
    if (await namedEnvironmentOf(admin, actor, scope)) {
      await reconcileEnvironmentScope(deps, scope);
      return;
    }
    if (!isPrimaryScope(scope)) {
      await resend();
      return;
    }
    const result = await reconcileNow(deps, node);
    if (result?.owner !== null) return;
    await tell(409, `scope ${node.scopeId} moved to another script of an app that keeps no owner of record, so its reconcile carried the ` +
      'entitlements, connection grants, contract bindings and switched-off modules and peers, and not the identity links or the connection ' +
      'sealing keys: compare those with what the app holds for the scope');
  } catch (err) {
    const failed = err instanceof Error ? err.message : String(err);
    console.warn('substrat: a moved scope was not reconciled at once; the scheduled reconcile does it', { ...node, moveId, err: failed });
    try {
      // The reconcile sends them after its own call, so one that was refused sent none.
      await resend();
      if (err instanceof ControlPlaneError && (err.status === 409 || err.status === 501)) {
        await tell(err.status, `scope ${node.scopeId} moved to another script and its app refused the reconcile there, so nothing the platform ` +
          `removed while it was being moved was taken off the new copy but the connection grants: ${failed}`);
      }
    } catch (again) {
      console.error('substrat: a moved scope may still hold what was taken back while it was being moved', {
        ...node, moveId, err: again instanceof Error ? again.message : String(again),
      });
    }
  }
}
