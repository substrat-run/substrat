import { appContractsOfManifestJson, importsOfManifestJson, type PlatformActorId, type Scope, type ScopeId, type SourceBuildService, type TenantId, type Vertical } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { useMisfits } from './contract-binding.js';
import { namedAppsOf } from './install-preflight.js';
import { runningVersionOf } from './platform-scope-stores.js';

/**
 * D-94: which app a person building for one scope may push at all: one nobody registered yet, or one
 * an earlier push recorded as built for that same scope. Judged before a build starts, again at the
 * publish, and by the directory in the registration itself. The answer is why not, or null.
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
 * D-94: what is judged before a scope builder's build starts, since a build already spends the
 * tenant's build time and saves the source it is given in the scope's workspace: the app is theirs
 * (`scopeTargetRefusal`) and the scope is an active one of an app, so a push that arrives after its
 * scope was closed leaves nothing behind. The scope it is for, or why not.
 */
export async function scopePushTarget(
  admin: Pick<HostAdmin, 'getScopeRecord'>,
  actor: PlatformActorId,
  bound: { tenantId: TenantId; scopeId: ScopeId },
  slug: string,
  existing: Pick<Vertical, 'builtForScope'> | undefined,
): Promise<{ scope: Scope & { vertical: string } } | { refusal: string }> {
  const target = scopeTargetRefusal(bound.scopeId, slug, existing);
  if (target) return { refusal: target };
  const scope = await admin.getScopeRecord(actor, bound.tenantId, bound.scopeId);
  return scope?.status === 'active' && scope.vertical
    ? { scope: { ...scope, vertical: scope.vertical } }
    : { refusal: `scope ${bound.scopeId} is not an active scope of an app` };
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
  const target = await scopePushTarget(admin, actor, bound, slug, existing);
  if ('refusal' in target) return target.refusal;
  const { scope } = target;
  const declared = appContractsOfManifestJson(manifestJson);
  if (!declared?.plugin) return 'building for a scope pushes only a plugin (`plugin: true` in the model)';
  const uses = Object.entries(declared.uses ?? {});
  if (uses.length === 0) return 'a plugin uses at least one contract of the app serving its scope';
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

/** A reaped scope's studio workspace, asked about before anything of the scope goes ({@link reapedWorkspaceOf}). */
export interface ReapedWorkspace {
  /**
   * Delete it, with its source and chats. The last step before the directory ends the scope, because it
   * cannot be undone and everything before it may still refuse; a failure leaves the scope archived and
   * its reap to be repeated. `commit` is the reap's mark (`markScopeStoresFenced`, D-71), which refuses
   * a scope restored meanwhile, so its workspace is kept.
   */
  remove(commit: () => Promise<void>): Promise<void>;
}

/**
 * The studio workspace kept for the people `scope`'s app let build there (D-94), which its reap deletes,
 * or undefined where there can be none. Called before the reap backs up or wipes anything, and it throws
 * while a turn or a build runs there or the studio does not answer, so an ordinary running build stops
 * a reap that has touched nothing. The builder is asked only about a scope somebody was let into: each
 * admission is written to the admin log before it is answered, and the scope's own record of it
 * (`HostAdmin.studioAdmission`, K-70) is caught up in the same unit, so a scope without one has no
 * workspace, and its reap does not wait for the builder. The record is read, never the admin log, which
 * may keep only a window. Nor has a copy of a scope a workspace. The record is read again at the removal:
 * an admission already on its way when the scope was archived lands late.
 */
export async function reapedWorkspaceOf(
  { admin, actor }: { admin: Pick<HostAdmin, 'studioAdmission'>; actor: PlatformActorId },
  builds: Pick<SourceBuildService, 'scopeWorkspace'> | undefined,
  scope: Scope,
): Promise<ReapedWorkspace | undefined> {
  const studio = builds?.scopeWorkspace;
  if (!studio || !isPrimaryScope(scope)) return undefined;
  if (!admin.studioAdmission) throw new ControlPlaneError(501, `scope ${scope.id} is not reaped: this host cannot tell whether anybody was let into its studio`);
  const read = admin.studioAdmission.bind(admin);
  const admitted = async () => (await read(actor, scope.tenantId, scope.id)) !== null;
  const failed = (e: unknown, what: string) =>
    new ControlPlaneError(e instanceof ControlPlaneError ? e.status : 502, `scope ${scope.id} is not reaped yet: ${what} (${e instanceof Error ? e.message : String(e)})`);
  if (await admitted()) {
    await studio.assertIdle(scope.tenantId, scope.id).catch((e: unknown) => {
      throw failed(e, 'its studio workspace cannot be removed now. This try has backed up and wiped nothing; reap it again');
    });
  }
  return {
    async remove(commit) {
      if (!(await admitted())) return;
      await commit();
      await studio.remove(scope.tenantId, scope.id).catch((e: unknown) => {
        throw failed(e, 'its data is wiped, but its studio workspace could not be removed. Reap it again to finish');
      });
    },
  };
}
