/**
 * Track B (scope-facets.md §7 and §8): which apps may upload a release that carries a facet, from two
 * settings of the control plane. `SCOPE_FACETS` opens a supervised scope's facet. `BROKER_FACETS` opens
 * a supervised broker's, which is a one-way step for the script that runs it, so `SCOPE_FACETS` never
 * opens it. Both take `on` (every app), or exact registry app IDs, comma-separated.
 *
 * A setting that leaves an app out never refuses what the app already runs ({@link facetsRunBy}): the
 * plane also refuses a release WITHOUT a facet its scopes or its brokers need, and the two together
 * would leave the app with no release it could push.
 */
import { storedDeployManifest, SUPERVISED_SCOPE_CLASS, PLATFORM_BROKER_FACET_MODULE, PLATFORM_SCOPE_FACET_MODULE, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { appsNamed, type AppSelection } from './app-selection.js';
import { SCOPE_STATUSES_WITH_ROWS } from './platform-entry.js';

export const SCOPE_FACETS_SETTING = 'SCOPE_FACETS';
export const BROKER_FACETS_SETTING = 'BROKER_FACETS';

/** A switch's own word written where apps go, which `appsNamed` would read as an app called that. */
const SWITCH_WORDS = ['off', 'true', 'false'];

/**
 * `on` or `all` for every app, or exact registry app IDs, comma-separated. Unset, blank and `off` select
 * none; anything else is refused, which also selects none. `on` is read exactly as written, as it was
 * when it was the only value: one with a space or a line break around it opened nothing, and still does.
 */
export function facetApps(setting: unknown): AppSelection {
  if (setting === 'on') return { state: 'selected', apps: 'all' };
  if (setting === 'off') return { state: 'none' };
  const named = appsNamed(setting);
  const readable = named.state !== 'selected' || named.apps === 'all' || !SWITCH_WORDS.some((word) => (named.apps as ReadonlySet<string>).has(word));
  return readable && named.state !== 'refused'
    ? named
    : { state: 'refused', reason: 'expected `on` for every app, `off`, or exact registry app IDs such as acme/todo' };
}

/** Whether a selection names `app`. With no app in hand, only one that names every app does. */
export function selectsApp(apps: ReadonlySet<string> | 'all' | undefined, app: string | undefined): boolean {
  return apps === 'all' || (app !== undefined && (apps?.has(app) ?? false));
}

/** One answer for each of the two facets. */
export interface Facets {
  readonly scope: boolean;
  readonly broker: boolean;
}

/** What {@link facetsRunBy} reads of the host. */
export type FacetsRunAdmin = Pick<HostAdmin, 'verticalServing' | 'listEnvironments' | 'listScopes' | 'versionManifest' | 'getVersion'>;

/**
 * Which facets an app already runs: those shipped by a version one of its scripts serves now (the app's
 * own, an earlier major's, a named environment's), or one a living install is bound to on no such script
 * (a pinned install, a preview). `row` is the app's registry row; with none, nothing runs.
 *
 * Each push records what its version ships (`platformScopeFacet`, `platformBrokerFacet`), and a version
 * with both scope classes also says so in its `doClasses`. A version pushed before the record is read
 * from its stored bundle, and only where a script serves it: that script is what the next release goes
 * onto. Throws where such a bundle cannot be read, since the answer is then not known.
 *
 * Environments are read for the owner's team, and for another only where it has an install on a script
 * that is neither the app's own nor an earlier major's. `substrat push` asks this of every app, so it
 * must not cost a read for each team that installed one.
 */
export async function facetsRunBy(
  admin: FacetsRunAdmin,
  actor: PlatformActorId,
  slug: string,
  row: { readonly ownerTenant: TenantId | null; readonly earlierMajors?: readonly { readonly ref: string; readonly versionId: string }[] } | undefined,
  fetchModules: ((deploymentRef: string) => Promise<readonly { readonly name: string }[]>) | undefined,
): Promise<Facets> {
  const runs = { scope: false, broker: false };
  const judged = new Set<string>();
  const judge = async (versionId: string | null | undefined, served: boolean): Promise<void> => {
    if (!versionId || judged.has(versionId) || (runs.scope && runs.broker)) return;
    judged.add(versionId);
    const json = await admin.versionManifest(actor, slug, versionId);
    // No stored manifest: pushed long before there was a facet to ship.
    if (!json) return;
    const manifest = storedDeployManifest.parse(JSON.parse(json));
    const { platformScopeFacet: scope, platformBrokerFacet: broker } = manifest;
    runs.scope ||= scope ?? manifest.doClasses.includes(SUPERVISED_SCOPE_CLASS);
    runs.broker ||= broker ?? false;
    if (!served || scope !== undefined) return;
    const ref = (await admin.getVersion(actor, versionId, slug))?.deploymentRef;
    if (!ref) return;
    if (!fetchModules) throw new Error(`the stored bundle of version ${versionId} cannot be read here`);
    const names = new Set((await fetchModules(ref)).map((m) => m.name));
    runs.scope ||= names.has(PLATFORM_SCOPE_FACET_MODULE);
    runs.broker ||= names.has(PLATFORM_BROKER_FACET_MODULE);
  };

  if (!row) return runs;
  const serving = await admin.verticalServing(actor, slug);
  await judge(serving?.versionId, true);
  for (const major of row.earlierMajors ?? []) await judge(major.versionId, true);
  if (runs.scope && runs.broker) return runs;
  const scopes = await admin.listScopes(actor, { vertical: slug, status: SCOPE_STATUSES_WITH_ROWS });
  const ownRefs = new Set([serving?.ref, ...(row.earlierMajors ?? []).map((m) => m.ref)]);
  const elsewhere = scopes.filter((s) => s.servingRef && !ownRefs.has(s.servingRef)).map((s) => s.tenantId);
  for (const tenantId of new Set([...(row.ownerTenant ? [row.ownerTenant] : []), ...elsewhere])) {
    for (const environment of await admin.listEnvironments(actor, tenantId, slug)) {
      await judge(environment.serving?.versionId, true);
      for (const major of environment.earlierMajors ?? []) await judge(major.versionId, true);
    }
  }
  for (const scope of scopes) if (!scope.servingRef) await judge(scope.verticalVersionId, false);
  return runs;
}
