import { appContractsOfManifestJson, importsOfManifestJson, type PlatformActorId, type Scope, type ScopeId, type SourceBuildService, type TenantId, type Vertical } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { useMisfits } from './contract-binding.js';
import { namedAppsOf } from './install-preflight.js';
import { runningVersionOf } from './platform-scope-stores.js';

/**
 * D-94: which app a person building for one scope may push at all: one nobody registered yet, or one
 * an earlier push recorded as built for that same scope. Judged before a build starts, since a build
 * already saves the source it is given, and again at the publish. The answer is why not, or null.
 */
export function scopeTargetRefusal(
  scopeId: ScopeId,
  slug: string,
  existing: Pick<Vertical, 'builtForScope'> | undefined,
): string | null {
  return existing && existing.builtForScope !== scopeId
    ? `app '${slug}' was not built for scope ${scopeId}: building for a scope changes only that scope's plugins`
    : null;
}

/**
 * D-94: what a person the app holding a scope let build may push, judged by the control plane at
 * the push and before anything is uploaded. Such a builder pushes only a plugin (`plugin: true`)
 * for that scope: every contract it uses is one the app serving the scope offers, in a shape that
 * fits; and the app is theirs to change (`scopeTargetRefusal`), so never the host app or another of
 * the tenant's. The answer is why the push is refused, or null.
 *
 * Nor may it reach another app by name. `calls` and `people` may name the app serving the scope
 * alone, by its registered name (a bare name could reach a listed app of the same name first), and
 * an event import is refused whoever it is from: one names an app, not a scope, so even the host's
 * would carry every store's events. Events reach a plugin only through a contract it uses.
 */
export async function scopeBuildRefusal(
  admin: Pick<HostAdmin, 'getScopeRecord' | 'verticalServing' | 'versionManifest'>,
  actor: PlatformActorId,
  bound: { tenantId: TenantId; scopeId: ScopeId },
  slug: string,
  existing: Pick<Vertical, 'builtForScope'> | undefined,
  manifestJson: string,
): Promise<string | null> {
  const target = scopeTargetRefusal(bound.scopeId, slug, existing);
  if (target) return target;
  const declared = appContractsOfManifestJson(manifestJson);
  if (!declared?.plugin) return 'building for a scope pushes only a plugin (`plugin: true` in the model)';
  const uses = Object.entries(declared.uses ?? {});
  if (uses.length === 0) return 'a plugin uses at least one contract of the app serving its scope';
  const scope = await admin.getScopeRecord(actor, bound.tenantId, bound.scopeId);
  if (!scope || scope.status !== 'active' || !scope.vertical) return `scope ${bound.scopeId} is not an active scope of an app`;
  const elsewhere = namedAppsOf(manifestJson, slug).named.find((n) => n.app !== scope.vertical);
  if (elsewhere) return `the plugin names app '${elsewhere.app}' (${elsewhere.via.join(', ')}): one built for scope ${bound.scopeId} may name only '${scope.vertical}', the app serving it`;
  const imports = importsOfManifestJson(manifestJson);
  if (imports.kind === 'unreadable' || (imports.kind === 'imports' && imports.rows.length > 0)) return 'a plugin built for a scope takes no events from an app by name, only through a contract it uses';
  const { versionId } = await runningVersionOf(admin, actor, scope);
  const host = versionId ? appContractsOfManifestJson(await admin.versionManifest(actor, scope.vertical, versionId)) : null;
  for (const [contract, use] of uses.sort(([a], [b]) => a.localeCompare(b))) {
    const offer = host?.offers?.[contract];
    if (!offer) return `the plugin uses ${contract}, which the app serving scope ${bound.scopeId} does not offer`;
    const misfits = useMisfits(use, offer);
    if (misfits.length > 0) {
      const first = misfits[0]!;
      return `the plugin uses ${contract} in a shape the app serving scope ${bound.scopeId} does not offer: ${first.path ? `${first.path}: ` : ''}${first.reason}`;
    }
  }
  return null;
}

/**
 * The last step of a scope's reap before the directory ends it (D-94): delete the studio workspace
 * kept for the people its app let build there, with their source and chats. Last, because it cannot
 * be undone and everything before it may still refuse; a failure leaves the scope archived and its
 * reap to be repeated. A copy of a scope has no workspace, and is not asked about. `commit` is the
 * reap's mark (`markScopeStoresFenced`, D-71), which refuses a scope restored meanwhile, so its
 * workspace is kept.
 */
export async function removeScopeWorkspace(
  builds: Pick<SourceBuildService, 'removeWorkspace'> | undefined,
  scope: Scope,
  commit: () => Promise<void>,
): Promise<void> {
  if (!builds?.removeWorkspace || !isPrimaryScope(scope)) return;
  await commit();
  try {
    await builds.removeWorkspace(scope.tenantId, scope.id);
  } catch (e) {
    throw new ControlPlaneError(
      e instanceof ControlPlaneError ? e.status : 502,
      `scope ${scope.id} is not reaped yet: its data is wiped, but its studio workspace could not be removed ` +
        `(${e instanceof Error ? e.message : String(e)}) — reap it again, without a new backup`,
    );
  }
}
