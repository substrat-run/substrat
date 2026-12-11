import { ownNameEntitlement, scopeId as scopeIdSchema } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import type { TenantNarrowedControlPlane } from './authority.js';
import { installEntitlements } from './provision.js';
import { appByScopeId } from './walk-all.js';

/**
 * The plugins a team's own people installed from the studio (D-94), joined to its Apps list.
 *
 * Such a plugin is the team's: its tenant owns it and pays for it, and D-80 gives the team the right
 * to see, disable and delete it. But it was installed through the control plane by somebody with no
 * dashboard, and the Apps list shows the dashboard's own rows. So the list asks the directory which
 * of the team's apps were built for a scope, and records each live install it has no row for
 * (`dashboard/adopt-app`). Every page of the app works from then on, Delete included.
 *
 * Only an app built for a scope is joined. Any other install the dashboard did not make (a managed
 * tenant's, staff's) stays out of the list, as before. Archived and reaped installs stay out too, and
 * an app the team deleted is not recorded again.
 *
 * A team with no such app costs one read of its own apps in the registry, and never more. A viewer may
 * not record an app, so theirs is joined the next time somebody who may opens the list.
 */
export async function adoptStudioInstalls(
  dash: Pick<ScopeStub, 'invoke'>,
  cp: Pick<TenantNarrowedControlPlane, 'listVerticals' | 'listLiveScopes' | 'listHostnames'>,
): Promise<number> {
  const built = new Map((await cp.listVerticals()).filter((v) => v.builtForScope).map((v) => [v.slug, v.name]));
  if (built.size === 0) return 0;
  const installs = (await cp.listLiveScopes()).filter(
    (s) => s.vertical && built.has(s.vertical) && s.status !== 'provisioning' && !s.forkedFrom && s.kind !== 'preview',
  );
  let adopted = 0;
  for (const install of installs) {
    if (await appByScopeId(dash, install.id)) continue;
    const hostname = (await cp.listHostnames(scopeIdSchema.parse(install.id))).find((h) => h.status === 'active')?.hostname ?? null;
    const row = await dash.invoke<{ deleted_at: string | null }>('dashboard/adopt-app', {
      appScopeId: install.id,
      verticalSlug: install.vertical,
      name: built.get(install.vertical!)!,
      hostname,
    });
    if (row.deleted_at === null) adopted++;
  }
  return adopted;
}

/** A plugin built in the studio that this team has to allow first, and the entitlements it would add. */
export interface StudioApproval {
  slug: string;
  name: string;
  entitlements: string[];
}

/**
 * The plugins built for one of the team's running apps that need an entitlement the team does not
 * have (D-94). The studio refuses to install one: who runs a store may not give the team an
 * entitlement, only the team's owner may, and this is the list they answer. The keys are the ones the
 * studio's install asks for, so a plugin's own name is left out while no other app goes by it: the
 * install adds that one.
 */
export async function studioApprovals(
  cp: Pick<TenantNarrowedControlPlane, 'listCatalog' | 'listLiveScopes' | 'listEntitlements'>,
): Promise<StudioApproval[]> {
  const catalog = await cp.listCatalog();
  const built = catalog.filter((v) => v.owned && v.builtForScope);
  if (built.length === 0) return [];
  const [live, grants] = await Promise.all([cp.listLiveScopes(), cp.listEntitlements()]);
  const scopes = new Set<string>(live.map((s) => s.id));
  const held = new Set(grants.map((g) => g.entitlementKey));
  const apps = [...catalog.map((v) => v.slug), ...live.flatMap((s) => (s.vertical ? [s.vertical] : []))];
  return built
    .filter((v) => scopes.has(v.builtForScope!))
    .map((v) => {
      const name = ownNameEntitlement(v.slug, apps);
      return { slug: v.slug, name: v.name, entitlements: installEntitlements(v.slug, v.entitlements).filter((key) => key !== name && !held.has(key)).sort() };
    })
    .filter((v) => v.entitlements.length > 0);
}

/**
 * The owner's yes: give the team what the plugin needs, and nothing else. `shown` is what the owner
 * was shown, so a push that asks for more in between is not approved unseen. Installs nothing: the
 * store's person confirms that in the studio.
 */
export async function approveStudioPlugin(
  cp: Pick<TenantNarrowedControlPlane, 'listCatalog' | 'listLiveScopes' | 'listEntitlements' | 'grantEntitlement'>,
  slug: string,
  shown: readonly string[],
): Promise<'approved' | 'not-waiting' | 'changed'> {
  const waiting = (await studioApprovals(cp)).find((v) => v.slug === slug);
  if (!waiting) return 'not-waiting';
  if (waiting.entitlements.length !== shown.length || !waiting.entitlements.every((key) => shown.includes(key))) return 'changed';
  for (const key of waiting.entitlements) await cp.grantEntitlement(key);
  return 'approved';
}
