/**
 * The control plane's half of K-63's erasure (#3624): find the apps of a tenant that take their
 * people from the app a person was erased at, and ask each one's door to remove them.
 *
 * A dependent is a scope of the same tenant whose RUNNING version declares `people.master` as the
 * erased scope's vertical (package.json `substrat.people`, carried on the deploy manifest). The
 * fan-out itself, its ledger and its retry are the kernel's (`reachDependents`,
 * `retryOwedDependentErasures`); this file supplies the directory reads and the deployment call.
 */
import { peopleOfManifestJson, type OwedDependentErasure, type PlatformActorId, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { DependentScope, HostAdmin } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The dependent scopes of `master`'s tenant. Throws when a scope's running version cannot be read,
 * since it may be a dependent: the caller reads this BEFORE erasing anything, so a refusal leaves
 * the erasure to be retried whole rather than reported without a dependent it missed.
 */
export async function dependentsOf(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing' | 'versionManifest'>,
  actor: PlatformActorId,
  master: Pick<Scope, 'id' | 'tenantId' | 'vertical'>,
): Promise<DependentScope[]> {
  if (!master.vertical) return [];
  const manifests = new Map<string, Promise<string | null>>();
  const dependents: DependentScope[] = [];
  for (const scope of await admin.listScopes(actor, { tenantId: master.tenantId })) {
    if (scope.id === master.id || !scope.vertical || scope.vertical === master.vertical || scope.status === 'reaped') continue;
    const { versionId } = await runningVersionOf(admin, actor, scope);
    if (!versionId) continue;
    const key: string = `${scope.vertical}@${versionId}`;
    if (!manifests.has(key)) manifests.set(key, admin.versionManifest(actor, scope.vertical, versionId));
    if (peopleOfManifestJson(await manifests.get(key)!)?.master === master.vertical) {
      dependents.push({ vertical: scope.vertical, scopeId: scope.id });
    }
  }
  return dependents;
}

/**
 * Ask the deployment that serves a dependent scope to erase a person there. A scope the directory
 * no longer has, or that no deployment serves, is not reached: it stays owed, and the reason says so.
 */
export function erasePersonAtScope(deps: {
  admin: Pick<HostAdmin, 'getScopeRecord'>;
  actor: PlatformActorId;
  deploymentOf: (scope: Scope) => Promise<Pick<VerticalClient, 'erasePerson'> | undefined>;
}): (owed: Pick<OwedDependentErasure, 'tenantId' | 'scopeId'>, principal: string) => Promise<unknown> {
  return async ({ tenantId, scopeId }, principal) => {
    const scope = await deps.admin.getScopeRecord(deps.actor, tenantId as TenantId, scopeId as ScopeId);
    if (!scope) throw new Error(`scope ${scopeId} is not in the directory`);
    const deployment = await deps.deploymentOf(scope);
    if (!deployment) throw new Error(`no deployment serves scope ${scopeId}`);
    return deployment.erasePerson({ tenantId, scopeId, principal });
  };
}
