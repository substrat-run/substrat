import {
  PLATFORM_BROKER_CLASS, PLATFORM_PASS_BOX_CLASS, PLATFORM_SWEEPER_CLASS, SUPERVISED_SCOPE_CLASS,
  z, type PlatformActorId, type Scope,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { followingChildrenOf } from './child-scopes.js';
import { PLATFORM_IDENTITY_CLASS } from './platform-entry.generated.js';
import { runningVersionsOf } from './platform-entry.js';
import { SCOPE_STORAGE_BINDING } from './scope-copy-cleanup.js';

/**
 * What a move between scripts carries is the scope's own store and its rows in the app's sign-in store
 * (`sign-in-move.ts`). A Durable Object lives in the script that declares its class, so anything a version
 * keeps in another class of its own stays behind when the scope is routed to another script. This module
 * judges, from the directory alone, whether the version a scope runs declares such a class, and a move is
 * refused where it does or where nobody can tell.
 */

/** Classes the platform supplies or rebuilds on the script a scope moves to: nothing in them is the app's. */
const PLATFORM_CLASSES: ReadonlySet<string> = new Set([
  SUPERVISED_SCOPE_CLASS, PLATFORM_SWEEPER_CLASS, PLATFORM_BROKER_CLASS, PLATFORM_PASS_BOX_CLASS,
]);

const storedState = z.object({
  doClasses: z.array(z.string()).optional(),
  bindings: z.array(z.object({ type: z.string(), name: z.string(), class_name: z.string().optional(), script_name: z.string().optional() })),
});

/**
 * The Durable Object classes a stored manifest names that a move does not carry, or `null` when the
 * manifest is missing or unreadable. The scope's own store is the class bound as `SCOPE` and as
 * nothing else, by the binding and never by a class name an app may choose. Every other class counts, whatever
 * it is bound as.
 */
export function uncarriedClassesOf(manifestJson: string | null | undefined): readonly string[] | null {
  if (!manifestJson) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson);
  } catch {
    return null;
  }
  const parsed = storedState.safeParse(raw);
  if (!parsed.success) return null;
  // A binding with a `script_name` reaches another script's class, which no move of this scope touches.
  const bound = parsed.data.bindings.filter((b) => b.type === 'durable_object_namespace' && b.class_name && !b.script_name);
  // Bound a second time under another name, the class has objects a move knows nothing of: it counts too.
  const own = bound.find((b) => b.name === SCOPE_STORAGE_BINDING)?.class_name;
  const scopeClass = bound.filter((b) => b.class_name === own).length === 1 ? own : undefined;
  const named = new Set([...(parsed.data.doClasses ?? []), ...bound.map((b) => b.class_name!)]);
  return [...named].filter((cls) => cls !== scopeClass && !PLATFORM_CLASSES.has(cls)).sort();
}

/**
 * Whether a stored manifest binds the app's sign-in store, and once: the class the platform's entry reads it
 * through, by its class and not by the binding's name. Bound a second time, it may hold objects under names a
 * move does not know, so it is not one a move carries.
 */
export function bindsSignInStore(manifestJson: string | null | undefined): boolean {
  if (!uncarriedClassesOf(manifestJson)?.includes(PLATFORM_IDENTITY_CLASS)) return false;
  const { bindings } = storedState.parse(JSON.parse(manifestJson!));
  return bindings.filter((b) => b.type === 'durable_object_namespace' && b.class_name === PLATFORM_IDENTITY_CLASS && !b.script_name).length === 1;
}

/** A move refused because it would leave something of the install behind, or nobody can tell. Nothing was moved. */
export class InstallNotMovable extends ControlPlaneError {
  constructor(readonly scopeId: string, readonly why: string) {
    super(409, `scope ${scopeId} was not moved to another script: ${why}. Nothing was moved, and it stays as it was`);
  }
}

export type StateAdmin = Pick<HostAdmin, 'verticalServing' | 'listEnvironments' | 'getVersion' | 'versionManifest'>;
type RunningScope = Pick<Scope, 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>;

/** The version `scope` runs and its stored manifest, or undefined when no version is on record for it. */
async function runningManifestOf(admin: StateAdmin, actor: PlatformActorId, scope: RunningScope) {
  const [versionId] = await runningVersionsOf(admin, actor, [scope]);
  // By id alone: a scope may name its app under the bare spelling of a prefixed slug (#417).
  const version = versionId ? await admin.getVersion(actor, versionId) : undefined;
  return version && { version, manifest: await admin.versionManifest(actor, version.verticalSlug, version.id) };
}

/**
 * The databases the version `scope` runs names by id in its own configuration, by binding, or null when that
 * cannot be read. The app made each one and every scope of the app shares it; the directory's ledger, which
 * holds the databases the platform makes for a tenant, does not have it.
 */
export async function ownDatabasesOf(admin: StateAdmin, actor: PlatformActorId, scope: RunningScope): Promise<string[] | null> {
  const manifest = (await runningManifestOf(admin, actor, scope))?.manifest;
  if (uncarriedClassesOf(manifest) === null) return null;
  return storedState.parse(JSON.parse(manifest!)).bindings.filter((b) => b.type === 'd1').map((b) => b.name).sort();
}

/**
 * What a move of `scope` has to carry beside its own store, judged by the version it runs now: `signIn` when
 * that version keeps a sign-in store, or the refusal when it holds state no move carries. Directory reads only.
 */
export async function stateToMove(
  admin: StateAdmin,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>,
): Promise<{ signIn: boolean; verticalSlug: string } | InstallNotMovable> {
  const running = await runningManifestOf(admin, actor, scope);
  if (!running) return new InstallNotMovable(scope.id, 'the platform has no record of the version it runs, so it cannot tell what that version holds');
  const { version, manifest } = running;
  const signIn = bindsSignInStore(manifest);
  const classes = uncarriedClassesOf(manifest)?.filter((cls) => !(signIn && cls === PLATFORM_IDENTITY_CLASS)) ?? null;
  if (classes === null) {
    return new InstallNotMovable(scope.id, `what version ${version.version} of '${version.verticalSlug}' holds could not be read`);
  }
  if (classes.length === 0) return { signIn, verticalSlug: version.verticalSlug };
  return new InstallNotMovable(scope.id, `version ${version.version} of '${version.verticalSlug}' holds state the platform cannot move (${classes.join(', ')})`);
}

/**
 * {@link InstallNotMovable} for `scope`, or undefined when a move carries all it holds. `ownStoreOnly`, for the
 * moves that take the scope's own store and nothing else: a preview's own, and one that leaves the data behind.
 */
export async function uncarriedStateRefusal(
  admin: StateAdmin, actor: PlatformActorId, scope: Parameters<typeof stateToMove>[2], opts: { ownStoreOnly?: boolean } = {},
): Promise<InstallNotMovable | undefined> {
  const state = await stateToMove(admin, actor, scope);
  if (state instanceof InstallNotMovable) return state;
  if (!opts.ownStoreOnly || !state.signIn) return undefined;
  return new InstallNotMovable(scope.id, `the version it runs of '${state.verticalSlug}' keeps sign-in records, and this move does not take them along`);
}

/** What a preview's or a fork's carry says of the state it did not bring: allowed, since the scope holds a copy, but never silent. */
export const leftBehindNote = (refusal: InstallNotMovable): string =>
  `${refusal.why}. Only the scope's own store was moved, so people may have to sign in or be invited again`;

/**
 * {@link InstallNotMovable} where moving `scope` alone onto the script `to` would part it from its parent or
 * from a child (K-64: a parent and its children run on one script), or undefined. A move between majors and an
 * environment's serve take the children along and do not ask this. One already on `to` is not parted from it.
 */
export async function familyRefusal(
  admin: Pick<HostAdmin, 'listScopes' | 'getScopeRecord'>,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'tenantId' | 'parentScopeId'>,
  to: string,
): Promise<InstallNotMovable | undefined> {
  if (scope.parentScopeId) {
    const parent = await admin.getScopeRecord(actor, scope.tenantId, scope.parentScopeId);
    if (parent?.servingRef !== to) return new InstallNotMovable(scope.id, `its parent ${scope.parentScopeId} is not on that script, and this move does not take it along`);
  }
  const left = (await followingChildrenOf(admin, actor, scope.tenantId, scope.id)).filter((child) => child.servingRef !== to);
  if (left.length === 0) return undefined;
  return new InstallNotMovable(scope.id, `this move does not take its child scopes along (${left.length}, the first ${left[0]!.id})`);
}
