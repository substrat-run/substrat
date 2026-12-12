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
 * Off unless the control plane asks for it (`ENVIRONMENT_OWN_CONNECTION_RECONCILE`).
 */
import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { reconcilePayloadFor, reconcileThenReassert, type ReconcileGatherAdmin, type SwitchCarryAdmin } from './reconcile.js';
import { versionReachedAt, type ScopeDeployment } from './scope-deployment.js';
import type { ReconciledInstance } from './vertical-client.js';

/** What `reconcileEnvironmentOwnScope` reads and writes. */
export interface EnvironmentOwnReconcileDeps {
  admin: ReconcileGatherAdmin &
    SwitchCarryAdmin &
    Pick<HostAdmin, 'getScopeRecord' | 'connectionReach' | 'verticalServing' | 'reassertSystemSwitches'>;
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
  const reached = await deps.deploymentFor(scope);
  if (!reached) return { outcome: 'skipped', reason: 'no-deployment' };
  // The version the reached deployment runs, as the provision route names it: a scope on its
  // environment's own script is not on production's, so `runningVersionOf` answers its bound version.
  const serving = reached.via === 'serving-script' ? await admin.verticalServing(actor, scope.vertical).catch(() => null) : null;
  const ranAs = versionReachedAt(reached.via, scope, serving);
  const payload = await reconcilePayloadFor(admin, actor, { tenantId: scope.tenantId, id: scope.id, vertical: scope.vertical }, ranAs);
  const node = { tenantId: scope.tenantId, scopeId: scope.id };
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
      // And one that keeps a record has none for an environment: nothing installed the app there.
      environment: true,
      ...carry,
    }),
  );
  // Seated ownerless by packages that predate `environment`: the scope still seals to the tenant's key,
  // so this is no reconcile, whatever the deployment answered.
  if (result.owner === null && result.sealingKeys === undefined) {
    throw new Error("the app's packages predate an environment's own sealing keys: update them and push the environment again");
  }
  return { outcome: 'reconciled', scopeId: scope.id, result };
}
