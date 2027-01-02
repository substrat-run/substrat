/**
 * Track B: a version that runs every scope in a facet, and has no object form beside it, never goes onto a
 * script that still holds scopes in the object form. Its `ScopeDO` is the supervisor, over the same storage,
 * and the supervisor refuses an object that holds a scope's rows (`ScopeFacetFenced`): nothing is lost, and
 * every such install is down until another version serves. So it is refused before anything moves.
 *
 * The other direction is `facet_scopes_need_class` in `api.ts`, and is asked first: on a script that has run the
 * supervisor class beside the object form, it refuses this version while any scope is in a facet or cannot be
 * read. What is left here is in the object form, so the directory alone answers and no deployment is called.
 */
import { OBJECT_SCOPES_LEFT_REASON, objectScopesLeftRefusal, PLATFORM_SCOPE_FACET_MODULE, substratError, type ObjectScopesLeft, type PlatformActorId, type SubstratError } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { facetFormsOf } from './facet-usage.js';
import { standingsOn } from './scope-end-form.js';

export interface ObjectScopesLeftDeps {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  /** A version's stored modules, for one whose push did not record what it ships. */
  readonly fetchModules?: ((deploymentRef: string) => Promise<readonly { readonly name: string }[]>) | undefined;
}

/**
 * Whether a version runs its scopes in facets alone. `unread` when its push did not record it and its stored
 * bundle does not read. One whose manifest is missing is not one, nor one whose manifest does not read, where it is the
 * version to be served: the serve refuses it for that. `running`: the version a script runs, where that says nothing.
 */
export async function facetsAlone({ admin, actor, fetchModules }: ObjectScopesLeftDeps, slug: string, versionId: string, running?: 'running'): Promise<boolean | 'unread'> {
  const json = await admin.versionManifest(actor, slug, versionId);
  if (!json) return false;
  const recorded = facetFormsOf(json).scopes;
  if (recorded.form !== 'unknown') return recorded.form === 'supervised';
  if (recorded.from === 'unreadable') return running ? 'unread' : false;
  const version = await admin.getVersion(actor, versionId, slug);
  if (facetFormsOf(json, version?.createdAt).scopes.form === 'object') return false;
  if (!version?.deploymentRef || !fetchModules) return 'unread';
  try {
    const modules = await fetchModules(version.deploymentRef);
    // A bundle that reads as nothing says nothing of the version.
    return modules.length === 0 ? 'unread' : modules.some((m) => m.name === PLATFORM_SCOPE_FACET_MODULE);
  } catch {
    return 'unread';
  }
}

/**
 * What a script holds in the object form: the scopes served from it, archived and provisioning ones too, and the copies kept
 * there of others, a reaped scope's included. A scope the directory places on no script may be there, so it counts as unread.
 */
async function leftOn(deps: ObjectScopesLeftDeps, slug: string, ref: string): Promise<ObjectScopesLeft> {
  try {
    const { asked, unplaced } = await standingsOn(deps, slug, ref);
    const copies = asked.filter((s) => s.copy).length;
    return { installs: asked.length - copies, copies, unread: unplaced.length };
  } catch {
    // More than one read takes, or no answer.
    return { installs: 0, copies: 0, unread: 'all' };
  }
}

/**
 * The refusal of `versionId` onto `script`, or null. Not asked where the script's own version already runs every
 * scope in a facet, nor where the script was turned to the end form (`scope-end-form.ts`, which judges what may
 * go there). The first is taken as it is recorded: should it have gone over such a scope before this was asked, the
 * scope is down already, and another version of that form changes nothing for it. Any other version costs one read,
 * its manifest.
 */
export async function objectScopesLeftOn(
  deps: ObjectScopesLeftDeps,
  slug: string,
  script: { readonly ref: string; readonly versionId: string },
  versionId: string,
): Promise<SubstratError | null> {
  const incoming = await facetsAlone(deps, slug, versionId);
  if (incoming === false) return null;
  if (script.versionId === versionId || (await facetsAlone(deps, slug, script.versionId)) === true) return null;
  if ((await deps.admin.scriptScopeForm?.(deps.actor, script.ref))?.state === 'supervised') return null;
  const left = await leftOn(deps, slug, script.ref);
  const text = objectScopesLeftRefusal({ ...left, ...(incoming === 'unread' ? { versionUnread: true } : {}) });
  return text ? substratError('conflict', text, { reason: OBJECT_SCOPES_LEFT_REASON }) : null;
}
