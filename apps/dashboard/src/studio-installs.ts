import { scopeId as scopeIdSchema } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import type { TenantNarrowedControlPlane } from './authority.js';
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
