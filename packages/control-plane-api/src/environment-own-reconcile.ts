/**
 * D-83, #3530 step 6: hand the scope of a named environment what its own connection gives it, as soon
 * as that connection is stored.
 *
 * A hosted scope seals to the keys projected into it, and only a reconcile projects them
 * (`/internal/reconcile`). The sweep reconciles installs alone, and only when their running version
 * moves, so after an environment given connections of its own stores its own Scrive account, its
 * scope went on sealing its parties' addresses to the tenant's key until somebody ran
 * `substrat scope provision` on it: the request then failed at the environment's own dispatch, and
 * nothing was sent anywhere. This is that reconcile, run once for that one scope, from the upsert.
 *
 * It reconciles only a scope that owns the stored connection and may use it: the scope of a named
 * environment whose reach is `own` (`connectionReach`, the rule every connection door asks). A
 * tenant's connection, an install's own connection and any scope whose reach is not `own` are left
 * as they are, so an install is reconciled exactly when it was before. What it carries is what the
 * provision route carries (`reconcilePayloadFor`, the switches recorded off), gathered for this scope,
 * so its keys are its own connection's in place of the tenant's (`sealingKeysForReach`), and never
 * production's. An environment's script holds no owner record, so the deployment seats the scope
 * ownerless and projects those keys; no owner is invented or copied from production. It writes no provision receipt: the sweep reads receipts of installs alone.
 *
 * The control plane runs it whenever an environment's own connection is stored.
 */
import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { reconcileEnvironmentScope } from './environment-reconcile.js';
import type { ReconcileGatherAdmin, SwitchCarryAdmin } from './reconcile.js';
import type { ScopeDeployment } from './scope-deployment.js';
import type { ReconciledInstance } from './vertical-client.js';

/** What `reconcileEnvironmentOwnScope` reads and writes. */
export interface EnvironmentOwnReconcileDeps {
  admin: ReconcileGatherAdmin &
    SwitchCarryAdmin &
    Pick<HostAdmin, 'listConnectionGrants' | 'getScopeRecord' | 'connectionReach' | 'verticalServing' | 'reassertSystemSwitches' | 'listEnvironments' | 'listScopes'>;
  actor: PlatformActorId;
  /** The deployment that serves the scope, by the ladder every reconcile climbs. */
  deploymentFor: (scope: Scope) => Promise<ScopeDeployment | undefined>;
}

/** Why a stored connection reconciled nothing. */
export type EnvironmentOwnReconcileSkip =
  /** The tenant's connection, which is production's: installs take its keys as before. */
  | 'tenant-connection'
  /** The owner is no scope of the tenant on record, or is bound to no app. */
  | 'unknown-scope'
  /** An install's own connection: an install is reconciled as it was before. */
  | 'install'
  /** A scope whose reach is not `own`: it may use no connection, so nothing is handed to it. */
  | 'not-own'
  /** No deployment serves the scope, so there is nowhere to project into. */
  | 'no-deployment';

export type EnvironmentOwnReconcileResult =
  | { outcome: 'reconciled'; scopeId: ScopeId; result: ReconciledInstance }
  | { outcome: 'skipped'; reason: EnvironmentOwnReconcileSkip };

/**
 * Whether `scope` is a named environment's, given connections of its own: the one kind of scope a
 * reconcile may seat without the owner record its app keeps (`ReconcileInstanceInput.environment`).
 */
export async function isOwnEnvironmentScope(
  admin: Pick<HostAdmin, 'connectionReach'>,
  actor: PlatformActorId,
  scope: Scope,
): Promise<boolean> {
  return !isPrimaryScope(scope) && (await admin.connectionReach(actor, scope.tenantId, scope.id)) === 'own';
}

/**
 * Reconcile the scope that owns the connection just stored, when it is the scope of a named
 * environment given connections of its own. Throws when the deployment refuses the reconcile, as the
 * provision route does; the caller decides what a failure does to its own answer.
 */
export async function reconcileEnvironmentOwnScope(
  deps: EnvironmentOwnReconcileDeps,
  connection: { tenantId: TenantId; ownerScopeId: ScopeId | null },
): Promise<EnvironmentOwnReconcileResult> {
  const { admin, actor } = deps;
  const scopeId = connection.ownerScopeId;
  if (scopeId === null) return { outcome: 'skipped', reason: 'tenant-connection' };
  const scope = await admin.getScopeRecord(actor, connection.tenantId, scopeId);
  if (!scope || scope.tenantId !== connection.tenantId || !scope.vertical) return { outcome: 'skipped', reason: 'unknown-scope' };
  if (isPrimaryScope(scope)) return { outcome: 'skipped', reason: 'install' };
  if (!(await isOwnEnvironmentScope(admin, actor, scope))) return { outcome: 'skipped', reason: 'not-own' };
  const result = await reconcileEnvironmentScope(deps, scope);
  if (result === null) return { outcome: 'skipped', reason: 'no-deployment' };
  // Seated ownerless by packages that predate `environment`: the scope still seals to the tenant's key,
  // so this is no reconcile, whatever the deployment answered.
  if (result.owner === null && result.sealingKeys === undefined) {
    throw new Error("the app's packages predate an environment's own sealing keys: update them and push the environment again");
  }
  return { outcome: 'reconciled', scopeId: scope.id, result };
}
