/**
 * D-83: what a reconcile of a named environment's scope carries, and how its answer is judged.
 *
 * A named environment's script never ran the install that writes an app's owner record, so its scope
 * is seated ownerless (`environment: true` beside `ownerless: 'seat'`): what its version declares,
 * with no owner made up. Before this, only an environment given connections of its own was reconciled
 * that way, so a clean-room environment was never seated at all: its declared peers held nothing, and
 * a call from the same-named environment of a peer app was answered 403. `substrat scope provision`
 * on it was refused 409 (no owner of record), since the flag was not sent.
 *
 * The peers are seated with what the environment's own version declares, bounded by what the app's
 * install holds for each (`peerCap`, kernel `peerSeatCapOf` over the install's peer status): never
 * a key the install does not hold live, never a peer the install holds switched off or not at all,
 * and never an undeclared caller, since only a declared peer is seated. Which environment of a peer
 * app may call is the edge rule's (`environmentPeerResolutionIn`), applied where the call is
 * resolved; an operator's switch on the environment's own scope is carried as on every reconcile.
 *
 * Fail closed: an app with no single active install, or an install whose deployment answers no held
 * keys (built before them), gives the environment's peers nothing. A status read that fails throws,
 * so a caller is never told the environment was seated when it could not be judged.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { environmentOfPreviewSlug, isPrimaryScope, peerSeatCapOf, type HostAdmin, type PeerSeatCap } from '@substrat-run/kernel';
import { reconcilePayloadFor, reconcileThenReassert, type ReconcileGatherAdmin, type SwitchCarryAdmin } from './reconcile.js';
import { versionReachedAt, type ScopeDeployment } from './scope-deployment.js';
import type { ReconciledInstance } from './vertical-client.js';

/** What `environmentReconcileFields` reads. */
export interface EnvironmentReconcileDeps {
  admin: Pick<HostAdmin, 'listEnvironments' | 'listScopes' | 'getScopeRecord'>;
  actor: PlatformActorId;
  /** The deployment that serves a scope, by the ladder every reconcile climbs. */
  deploymentFor: (scope: Scope) => Promise<ScopeDeployment | undefined>;
}

/** The fields a reconcile of a named environment's scope adds to its body. */
export interface EnvironmentReconcileFields {
  environment: true;
  peerCap: Record<string, string[]>;
}

/** The named environment `scope` belongs to, or null for an install and any other scope. */
export async function namedEnvironmentOf(
  admin: Pick<HostAdmin, 'listEnvironments'>,
  actor: PlatformActorId,
  scope: Pick<Scope, 'tenantId' | 'vertical' | 'kind' | 'slug' | 'forkedFrom'>,
): Promise<string | null> {
  if (!scope.vertical || isPrimaryScope(scope) || scope.kind !== 'preview') return null;
  const name = environmentOfPreviewSlug(scope.vertical, scope.slug);
  if (name === null) return null;
  const named = await admin.listEnvironments(actor, scope.tenantId, scope.vertical);
  return named.some((e) => !e.production && e.name === name) ? name : null;
}

/**
 * The app's install the environment is bounded by: the scope it was forked from when that is an
 * active install, else the app's one active install in the tenant. Several, or none: null.
 */
async function installOf(deps: EnvironmentReconcileDeps, scope: Scope): Promise<Scope | null> {
  if (scope.forkedFrom) {
    const source = await deps.admin.getScopeRecord(deps.actor, scope.tenantId, scope.forkedFrom);
    if (source && source.status === 'active' && source.vertical === scope.vertical && isPrimaryScope(source)) return source;
  }
  const installs = (await deps.admin.listScopes(deps.actor, { tenantId: scope.tenantId, vertical: scope.vertical as string, status: ['active'] }))
    .filter((s) => isPrimaryScope(s) && s.vertical === scope.vertical);
  return installs.length === 1 ? installs[0]! : null;
}

/** The most an environment of the app is seated with for its peers: what its install holds. */
export async function installPeerCap(deps: EnvironmentReconcileDeps, scope: Scope): Promise<PeerSeatCap> {
  const install = await installOf(deps, scope);
  if (!install) return {};
  const reached = await deps.deploymentFor(install);
  if (!reached) return {};
  return peerSeatCapOf(await reached.client.peerGrantsStatus({ scopeId: install.id }));
}

/** The fields to add to a reconcile of `scope`: null for a scope that is no named environment's. */
export async function environmentReconcileFields(deps: EnvironmentReconcileDeps, scope: Scope): Promise<EnvironmentReconcileFields | null> {
  if ((await namedEnvironmentOf(deps.admin, deps.actor, scope)) === null) return null;
  const cap = await installPeerCap(deps, scope);
  return { environment: true, peerCap: Object.fromEntries(Object.entries(cap).map(([k, v]) => [k, [...v]])) };
}

/**
 * Why a seated environment's answer is no reconcile, or null: a deployment whose packages predate the
 * cap seated every declared peer, so its answer must not be taken for a bounded seat.
 */
export function environmentSeatRefusal(result: Pick<ReconciledInstance, 'owner' | 'peerCapped'>): string | null {
  if (result.owner === null && result.peerCapped !== true) {
    return "the app's packages predate an environment's bounded peer seat: update them and push the environment again";
  }
  return null;
}

/** What `reconcileEnvironmentScope` reads and writes. */
export interface EnvironmentScopeReconcileDeps extends EnvironmentReconcileDeps {
  admin: EnvironmentReconcileDeps['admin'] & ReconcileGatherAdmin & SwitchCarryAdmin & Pick<HostAdmin, 'verticalServing' | 'reassertSystemSwitches' | 'connectionReach'>;
}

/**
 * Reconcile a named environment's scope: seated ownerless with what its version declares, its peers
 * bounded by the install (above), the recorded-off positions re-asserted after. It writes no provision
 * receipt: the sweep reads receipts of installs alone. Null when nothing serves the scope; throws when it
 * is no named environment's, when the deployment refuses, or when its packages predate the bound.
 */
export async function reconcileEnvironmentScope(deps: EnvironmentScopeReconcileDeps, scope: Scope): Promise<ReconciledInstance | null> {
  const { admin, actor } = deps;
  if (!scope.vertical) throw new Error(`scope ${scope.id} is bound to no app`);
  const fields = await environmentReconcileFields(deps, scope);
  if (fields === null) throw new Error(`scope ${scope.id} is no named environment's`);
  const reached = await deps.deploymentFor(scope);
  if (!reached) return null;
  const own = (await admin.connectionReach(actor, scope.tenantId, scope.id)) === 'own';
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
      // Sealing keys only for an environment given connections of its own: one given none keeps what it holds.
      ...(own ? { connectionKeys: payload.connectionKeys as never } : {}),
      ...(payload.entityGrants ? { entityGrants: payload.entityGrants } : {}),
      // As the provision route: a vertical with no owner of record still seats what its version declares,
      // and one that keeps a record has none for an environment: nothing installed the app there.
      ownerless: 'seat',
      ...fields,
      ...carry,
    }),
  );
  const refused = environmentSeatRefusal(result);
  if (refused) throw new Error(refused);
  return result;
}
