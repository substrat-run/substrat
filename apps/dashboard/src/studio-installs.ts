import { ownNameEntitlement, scopeId as scopeIdSchema } from '@substrat-run/contracts';
import { DELETE_UNFINISHED } from './rows.js';
import { defaultHostnameAmong } from '@substrat-run/control-plane-api/app-install';
import { homeScopeAmong, type ScopeStub } from '@substrat-run/kernel';
import type { TenantNarrowedControlPlane } from './authority.js';
import { installEntitlements } from './provision.js';
import type { DashboardAppRow } from './module.js';
import { allApps, walkAll } from './walk-all.js';

/**
 * The installs of the team's own apps that somebody made through the control plane, joined to its
 * Apps list: a plugin the team's people installed from the studio (D-94), and an app installed with
 * `substrat install` (#4599).
 *
 * Such an install is the team's: its tenant owns the app and pays for it, and D-80 gives the team the
 * right to see, disable and delete it. But it was installed with no dashboard in the way, and the Apps
 * list shows the dashboard's own rows. So the list asks the directory for the live installs of the
 * apps the team owns, and records each it has no row for (`dashboard/adopt-app`), under the name its
 * scope was given. Every page of the app works from then on, Delete included.
 *
 * Only an install of an app the team owns is joined. Any other install the dashboard did not make (a
 * managed tenant's of another team's app, say) stays out of the list, as before. Archived and reaped
 * installs stay out too, and an app the team deleted is not recorded again.
 *
 * Only an install that FINISHED is joined, and only the install itself: the app's home scope in the
 * team (K-64, `homeScopeAmong`), active and bound to a version. A sibling, a child, a copy and a preview
 * are scopes of an install, never installs of their own; one that stopped part way stays out until it
 * is finished (`substrat install` again finishes it in place). A row is recorded under the install's
 * default hostname, its primary surface's (`defaultHostnameAmong`). One install whose hostnames cannot
 * be read is left for the next list, and the others are still joined.
 *
 * A team that owns no app costs one read of its own apps in the registry, and never more; one that does
 * reads its rows once, however many installs it has. A viewer may not record an app, so theirs is joined
 * the next time somebody who may opens the list.
 */
export async function adoptStudioInstalls(
  dash: Pick<ScopeStub, 'invoke'>,
  cp: Pick<TenantNarrowedControlPlane, 'listVerticals' | 'listLiveScopes' | 'listHostnames'>,
): Promise<number> {
  const verticals = await cp.listVerticals();
  const owned = new Map(verticals.map((v) => [v.slug, v.name]));
  const studio = new Set(verticals.filter((v) => v.builtForScope).map((v) => v.slug));
  if (owned.size === 0) return 0;
  const live = await cp.listLiveScopes();
  const installs = [...owned.keys()].flatMap((slug) => {
    const home = homeScopeAmong(live.filter((s) => s.vertical === slug));
    return home && home.status === 'active' && home.verticalVersionId !== null ? [home] : [];
  });
  if (installs.length === 0) return 0;
  const recorded = new Map((await allApps(dash)).map((a) => [a.app_scope_id, a]));
  let adopted = 0;
  for (const install of installs) {
    const existing = recorded.get(install.id);
    if (existing) {
      if (existing.status === 'failed' && existing.vertical_slug === install.vertical &&
          await recoverFinishedInstall(dash, cp, existing, live).catch(() => null)) adopted++;
      continue;
    }
    let hostname: string | null;
    try {
      hostname = defaultHostnameAmong((await cp.listHostnames(scopeIdSchema.parse(install.id))).filter((h) => h.status === 'active'));
    } catch {
      continue;
    }
    const row = await dash.invoke<{ deleted_at: string | null }>('dashboard/adopt-app', {
      appScopeId: install.id,
      verticalSlug: install.vertical,
      // The name the install was given (`substrat install --name`), else its app's: a scope given none goes by its slug.
      name: install.name && install.name !== install.slug ? install.name : owned.get(install.vertical!)!,
      hostname,
      createdBy: studio.has(install.vertical!) ? 'studio' : 'cli',
    });
    if (row.deleted_at === null) adopted++;
  }
  return adopted;
}

// A bound scope proves completion only for failures before binding. In
// particular, identity setup can fail on an already active and bound app.
export async function recoverFinishedInstall(
  dash: Pick<ScopeStub, 'invoke'>,
  cp: Pick<TenantNarrowedControlPlane, 'listLiveScopes' | 'listHostnames' | 'listVerticals'>,
  app: DashboardAppRow,
  live?: Awaited<ReturnType<TenantNarrowedControlPlane['listLiveScopes']>>,
): Promise<DashboardAppRow | null> {
  // An app whose deletion began never comes back through here: its scope is being wiped, not finished.
  if (app.provision_result === DELETE_UNFINISHED) return null;
  const appScopeId = app.app_scope_id;
  const failures = (await walkAll(dash, 'dashboard/install-steps', { appScopeId })).filter((s) => s.status === 'failed');
  if (!failures.length || failures.some((s) => !['directory', 'provision', 'activate'].includes(s.step))) return null;
  if (!live && !(await cp.listVerticals()).some((v) => v.slug === app.vertical_slug)) return null;
  const home = homeScopeAmong((live ?? await cp.listLiveScopes()).filter((s) => s.vertical === app.vertical_slug));
  if (!home || home.id !== appScopeId || home.status !== 'active' || !home.verticalVersionId) return null;
  const hostname = defaultHostnameAmong((await cp.listHostnames(home.id)).filter((h) => h.status === 'active'));
  return dash.invoke<DashboardAppRow>('dashboard/mark-app-active', { appScopeId, ...(hostname ? { hostname } : {}) });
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
