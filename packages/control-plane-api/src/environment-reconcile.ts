/**
 * D-83: what a reconcile of a named environment's scope carries, and how its answer is judged.
 *
 * A named environment's script never ran the install that writes an app's owner record, so its scope
 * is seated ownerless, through the deployment's own route for it (`/internal/environment-seat`): what
 * its version declares, with no owner made up. Before this, only an environment given connections of its own was reconciled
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
 * The cap is stored in the scope and bounds what its peers hold from then on, so the next seat takes
 * back what the install has since lost or switched off, and gives back what it regained.
 *
 * Fail closed: an app with no single active install, or an install whose deployment answers no held
 * keys (built before them), gives the environment's peers nothing. A status read that fails throws,
 * so a caller is never told the environment was seated when it could not be judged. A deployment
 * whose packages predate the route is never asked to seat at all: it would seat every declared peer.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { environmentOfPreviewSlug, isPrimaryScope, peerSeatCapOf, type HostAdmin, type PeerSeatCap } from '@substrat-run/kernel';
import { reconcilePayloadFor, reconcileThenReassert, type ReconcileGatherAdmin, type SwitchCarryAdmin } from './reconcile.js';
import { versionReachedAt, type ScopeDeployment } from './scope-deployment.js';
import type { ReconciledInstance } from './vertical-client.js';

/** What `environmentPeerCap` reads. */
export interface EnvironmentReconcileDeps {
  admin: Pick<HostAdmin, 'listEnvironments' | 'listScopes' | 'getScopeRecord'>;
  actor: PlatformActorId;
  /** The deployment that serves a scope, by the ladder every reconcile climbs. */
  deploymentFor: (scope: Scope) => Promise<ScopeDeployment | undefined>;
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

/**
 * The cap a seat of `scope` carries (`VerticalClient.seatEnvironment`): null for a scope that is no
 * named environment's, which is reconciled as any other scope.
 */
export async function environmentPeerCap(deps: EnvironmentReconcileDeps, scope: Scope): Promise<Record<string, string[]> | null> {
  if ((await namedEnvironmentOf(deps.admin, deps.actor, scope)) === null) return null;
  const cap = await installPeerCap(deps, scope);
  return Object.fromEntries(Object.entries(cap).map(([k, v]) => [k, [...v]]));
}

/** What `reconcileEnvironmentScope` reads and writes. */
export interface EnvironmentScopeReconcileDeps extends EnvironmentReconcileDeps {
  admin: EnvironmentReconcileDeps['admin'] & ReconcileGatherAdmin & SwitchCarryAdmin & Pick<HostAdmin, 'listConnectionGrants' | 'verticalServing' | 'reassertSystemSwitches' | 'connectionReach'>;
}

/**
 * Seat a named environment's scope: ownerless with what its version declares, its peers bounded by the
 * install (above), the recorded-off positions re-asserted after. It writes no provision receipt: the
 * sweep reads receipts of installs alone. Null when nothing serves the scope; throws when it is no named
 * environment's, when the deployment refuses, or when its packages predate the route (409, nothing seated).
 */
export async function reconcileEnvironmentScope(deps: EnvironmentScopeReconcileDeps, scope: Scope, existing?: boolean): Promise<ReconciledInstance | null> {
  const { admin, actor } = deps;
  if (!scope.vertical) throw new Error(`scope ${scope.id} is bound to no app`);
  const peerCap = await environmentPeerCap(deps, scope);
  if (peerCap === null) throw new Error(`scope ${scope.id} is no named environment's`);
  const reached = await deps.deploymentFor(scope);
  if (!reached) return null;
  const own = (await admin.connectionReach(actor, scope.tenantId, scope.id)) === 'own';
  // The version the reached deployment runs, as the provision route names it: a scope on its
  // environment's own script is not on production's, so `runningVersionOf` answers its bound version.
  // Kept: a failed read names the bound version, which picks no script: the deployment is already reached.
  const serving = reached.via === 'serving-script' ? await admin.verticalServing(actor, scope.vertical).catch(() => null) : null;
  const ranAs = versionReachedAt(reached.via, scope, serving);
  const payload = await reconcilePayloadFor(admin, actor, { tenantId: scope.tenantId, id: scope.id, vertical: scope.vertical }, ranAs);
  const node = { tenantId: scope.tenantId, scopeId: scope.id };
  const result = await reconcileThenReassert(admin, actor, scope, reached.client, 'reconcile', (carry) =>
    reached.client.seatEnvironment({
      ...node,
      entitlements: payload.entitlements as never,
      connectionGrants: payload.connectionGrants as never,
      connectionEntityGrants: payload.connectionEntityGrants as never,
      // Sealing keys only for an environment given connections of its own: one given none keeps what it holds.
      ...(own ? { connectionKeys: payload.connectionKeys as never } : {}),
      peerCap,
      ...carry,
    }),
  existing);
  return result;
}
