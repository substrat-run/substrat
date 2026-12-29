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
 * A named environment's scope is seated as one (`reconcileEnvironmentScope`). Any other preview or fork is reconciled
 * by nothing (`isPrimaryScope`): only the connection grants taken back are sent to its new copy.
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

/** How long one request spends reconciling the scopes it moved, however many they are. The moves themselves do not count. */
export const MOVED_RECONCILE_MS = 10_000;

type Node = { tenantId: TenantId; scopeId: ScopeId };

/**
 * Run it for one scope, for `waitMs` at most. Never throws: the route has moved, and the receipt it cleared brings
 * the scheduled reconcile. No pass takes a scope that is not an install (a preview, a fork, a named environment),
 * so for one of those a reconcile that failed or ran out of time is told to staff.
 */
export async function reconcileMovedScope(deps: MovedScopeDeps, node: Node, moveId: string, waitMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = waitMs <= 0 || await Promise.race([
    reconcileAtOnce(deps, node, moveId).then(() => false),
    new Promise<true>((up) => { timer = setTimeout(() => up(true), waitMs); }),
  ]).finally(() => clearTimeout(timer));
  if (late) await notReconciled(deps, node, moveId, new ControlPlaneError(504, waitMs <= 0
    ? 'its copy there was not asked: this request had spent its time reconciling the scopes it moved before'
    : 'its copy there was not reconciled in time'));
}

const tellStaff = ({ admin, actor }: MovedScopeDeps, node: Node, moveId: string, status: number, message: string): Promise<void> =>
  admin.recordOpsFailure({
    actor, operation: 'scope.move', stage: 'reconcile', tenantId: null, scopeId: node.scopeId, reference: moveId,
    status, message: `scope ${node.scopeId} moved to another script ${message}`,
  });

/**
 * A reconcile that did not complete: told to staff when no later one can answer for it. Never throws. `stillHeld`: why
 * the connection grants taken back could not be sent to the new copy on their own either.
 */
async function notReconciled(deps: MovedScopeDeps, node: Node, moveId: string, err: unknown, stillHeld?: string): Promise<void> {
  const failed = err instanceof Error ? err.message : String(err);
  const status = err instanceof ControlPlaneError ? err.status : 500;
  const held = stillHeld ? `. The connection grants taken back meanwhile may still be held there: ${stillHeld}` : '';
  console.warn('substrat: a moved scope was not reconciled within its move', { ...node, moveId, err: failed, ...(stillHeld ? { stillHeld } : {}) });
  try {
    const scope = await deps.admin.getScopeRecord(deps.actor, node.tenantId, node.scopeId);
    if (scope && !isPrimaryScope(scope)) {
      await tellStaff(deps, node, moveId, status, 'and what the platform changed while it was being moved may not have reached the new copy. ' +
        `No scheduled reconcile takes a preview, a fork or a named environment; \`substrat scope provision\` seats a named environment again: ${failed}${held}`);
    } else if (status === 409 || status === 501) {
      await tellStaff(deps, node, moveId, status, 'and its app refused the reconcile there, so nothing the platform removed while it was being ' +
        `moved was taken off the new copy${stillHeld ? '' : ' but the connection grants'}: ${failed}${held}`);
    }
  } catch (again) {
    console.error('substrat: a moved scope was not reconciled, and staff could not be told', { ...node, moveId, err: again instanceof Error ? again.message : String(again) });
  }
}

async function reconcileAtOnce(deps: MovedScopeDeps, node: Node, moveId: string): Promise<void> {
  const { admin, actor } = deps;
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
    await tellStaff(deps, node, moveId, 409, 'of an app that keeps no owner of record, so its reconcile carried the ' +
      'entitlements, connection grants, contract bindings and switched-off modules and peers, and not the identity links or the connection ' +
      'sealing keys: compare those with what the app holds for the scope');
  } catch (err) {
    // The reconcile sends them after its own call, so one that was refused sent none.
    const stillHeld = await resend().then(() => undefined, (again: unknown) => (again instanceof Error ? again.message : String(again)));
    await notReconciled(deps, node, moveId, err, stillHeld);
  }
}
