import {
  PLATFORM_BROKER_CLASS, PLATFORM_PASS_BOX_CLASS, PLATFORM_SWEEPER_CLASS, SUPERVISED_SCOPE_CLASS,
  z, type PlatformActorId, type Scope, type SignInStoreChange,
} from '@substrat-run/contracts';
import type { HostAdmin, MoveUnheld } from '@substrat-run/kernel';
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
  bindings: z.array(z.object({ type: z.string(), name: z.string(), class_name: z.string().optional(), script_name: z.string().optional(), id: z.string().optional() })),
});

/** What a stored manifest declares of the state it keeps, or null when it is missing or unreadable. */
function storedStateOf(manifestJson: string | null | undefined): z.infer<typeof storedState> | null {
  if (!manifestJson) return null;
  try {
    return storedState.safeParse(JSON.parse(manifestJson)).data ?? null;
  } catch {
    return null;
  }
}

/** What one version's stored manifest says of the storage it was pushed with, by name and type alone. */
export type DeclaredStorage =
  /** No manifest on record, or one from before the field. */
  | { readonly kind: 'not-on-record' }
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'storage';
      /** Every class its migrations name, one it no longer binds included. */
      readonly classes: readonly string[];
      /** `script` is the other script a class is bound from, when it is not this one's own. */
      readonly bindings: readonly { readonly name: string; readonly type: string; readonly className?: string; readonly script?: string }[];
    };

/** {@link DeclaredStorage} of a stored manifest. A binding's id, its value and everything else it carries stay out. */
export function declaredStorageOf(manifestJson: string | null | undefined): DeclaredStorage {
  if (!manifestJson) return { kind: 'not-on-record' };
  let manifest: unknown;
  try {
    manifest = JSON.parse(manifestJson);
  } catch {
    return { kind: 'unreadable' };
  }
  if ((manifest as { bindings?: unknown } | null)?.bindings === undefined) return { kind: 'not-on-record' };
  const stored = storedState.safeParse(manifest).data;
  if (!stored) return { kind: 'unreadable' };
  return {
    kind: 'storage',
    classes: [...new Set(stored.doClasses ?? [])].sort(),
    bindings: stored.bindings.map((b) => ({
      name: b.name, type: b.type, ...(b.class_name ? { className: b.class_name } : {}), ...(b.script_name ? { script: b.script_name } : {}),
    })),
  };
}

/**
 * The Durable Object classes a stored manifest names that a move does not carry, or `null` when the
 * manifest is missing or unreadable. The scope's own store is the class bound as `SCOPE` and as
 * nothing else, by the binding and never by a class name an app may choose. Every other class counts, whatever
 * it is bound as.
 */
export function uncarriedClassesOf(manifestJson: string | null | undefined): readonly string[] | null {
  const stored = storedStateOf(manifestJson);
  if (!stored) return null;
  // A binding with a `script_name` reaches another script's class, which no move of this scope touches.
  const bound = stored.bindings.filter((b) => b.type === 'durable_object_namespace' && b.class_name && !b.script_name);
  // Bound a second time under another name, the class has objects a move knows nothing of: it counts too.
  const own = bound.find((b) => b.name === SCOPE_STORAGE_BINDING)?.class_name;
  const scopeClass = bound.filter((b) => b.class_name === own).length === 1 ? own : undefined;
  const named = new Set([...(stored.doClasses ?? []), ...bound.map((b) => b.class_name!)]);
  return [...named].filter((cls) => cls !== scopeClass && !PLATFORM_CLASSES.has(cls)).sort();
}

/** The bindings a script holds now, as the dispatch namespace answers them. Throws when they cannot be read whole. */
export type ReadScriptBindingsFn = (script: string) => Promise<readonly unknown[]>;

/**
 * {@link uncarriedClassesOf} for the script itself: the classes its bindings name now and, with `manifestJson`, those
 * the version it was uploaded from declared. A binding does not show a class nothing binds, and a manifest does not
 * show what a script holds now, so the two are joined. Null when either cannot be read.
 *
 * An empty list, or one without a class binding the script was uploaded with (each its manifest declares, or
 * `mustBind`), is not the script's whole answer, so it is unread and never "no class".
 */
export function scriptClassesHeld(
  script: string, bindings: readonly unknown[], { manifestJson, mustBind }: { readonly manifestJson?: string | null; readonly mustBind?: string } = {},
): readonly string[] | null {
  const read = storedState.shape.bindings.safeParse(bindings).data;
  if (!read?.length) return null;
  const classes = read.filter((b) => b.type === 'durable_object_namespace');
  if (classes.some((b) => !b.class_name) || (mustBind && !classes.some((b) => b.class_name === mustBind))) return null;
  const uploadedWith = storedStateOf(manifestJson)?.bindings.filter((b) => b.type === 'durable_object_namespace') ?? [];
  if (!uploadedWith.every((b) => classes.some((c) => c.name === b.name && c.class_name === b.class_name))) return null;
  // The namespace may name the script itself as the one that defines the class.
  const live = uncarriedClassesOf(JSON.stringify({ bindings: read.map(({ script_name: at, ...b }) => (at && at !== script ? { ...b, script_name: at } : b)) }));
  const declared = manifestJson === undefined ? [] : uncarriedClassesOf(manifestJson);
  return live && declared && [...new Set([...live, ...declared])].sort();
}

/**
 * Why a script that holds the classes `own` stays, or null: one of them is not among those the script the app is
 * served from binds, or one side could not be read. Unread is held. By what it binds, since a script keeps every
 * class it was ever given, one its running version stopped using included. A class on both is not held here: whether an
 * install was moved from the script is another guard's to ask (`moved-from-scripts.ts`), and it holds the script
 * only until every such install is reaped. So a class on both is let go with all its objects on the old script,
 * those the app shares between installs included.
 */
export function classesHeldRefusal(own: readonly string[] | null, serving: { readonly ref: string | null; readonly classes: readonly string[] | null }): string | null {
  if (!own) return 'which data classes of the app it declares could not be read';
  if (own.length === 0) return null;
  if (!serving.classes) return `it declares data classes of the app (${own.join(', ')}), and which of them the serving script '${serving.ref}' binds could not be read`;
  const only = own.filter((cls) => !serving.classes!.includes(cls));
  if (only.length === 0) return null;
  return `it declares data classes of the app (${only.join(', ')}) that ${serving.ref ? `the serving script '${serving.ref}' does not bind` : 'no serving script binds'}`;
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

/** The app's classes a stored manifest binds on its own script, once per binding, or null when it cannot be read. */
const boundClassesOf = (manifestJson: string | null | undefined): string[] | null =>
  storedStateOf(manifestJson)?.bindings.flatMap((b) => (b.type === 'durable_object_namespace' && b.class_name && !b.script_name ? [b.class_name] : [])) ?? null;

/**
 * What releasing `incomingId` on the script `served` describes changes about where the installs on it keep
 * sign-in, or undefined when nothing does, or when either version's manifest cannot be read.
 *
 * Judged by the bindings: a version's `doClasses` keep every class its migrations ever named, so a class it
 * stopped using is still among them. The script's own are what tells whether it was ever given the store.
 */
export async function signInStoreChange(
  admin: Pick<HostAdmin, 'versionManifest' | 'listScopes'>,
  actor: PlatformActorId,
  vertical: string,
  served: { ref: string; versionId: string; doClasses: readonly string[] },
  incomingId: string,
): Promise<SignInStoreChange | undefined> {
  if (served.versionId === incomingId) return undefined;
  const [before, after] = await Promise.all([served.versionId, incomingId].map((id) => admin.versionManifest(actor, vertical, id)));
  const [was, is] = [boundClassesOf(before), boundClassesOf(after)];
  if (!was || !is) return undefined;
  // Bound more than once it is the store too: the platform's entry reads the first. Only a move needs it bound once.
  const [had, has] = [was.includes(PLATFORM_IDENTITY_CLASS), is.includes(PLATFORM_IDENTITY_CLASS)];
  if (had === has) return undefined;
  const store = had ? 'left' : served.doClasses.includes(PLATFORM_IDENTITY_CLASS) ? 'returning' : 'new';
  const scopes = await admin.listScopes(actor, { vertical, status: ['active', 'suspended', 'archived'] });
  if (!scopes.some((s) => s.servingRef === served.ref && !s.forkedFrom && s.kind !== 'preview')) return undefined;
  const dropped = (uncarriedClassesOf(before) ?? []).filter((cls) => cls !== PLATFORM_IDENTITY_CLASS && was.includes(cls) && !is.includes(cls));
  return { store, dropped };
}

/** A move refused because it would leave something of the install behind, or nobody can tell. Nothing was moved. */
export class InstallNotMovable extends ControlPlaneError {
  constructor(readonly scopeId: string, readonly why: string) {
    super(409, `scope ${scopeId} was not moved to another script: ${why}. Nothing was moved, and it stays as it was`);
  }
}

export type StateAdmin = Pick<HostAdmin, 'verticalServing' | 'listVerticals' | 'listEnvironments' | 'getVersion' | 'versionManifest'>;
type RunningScope = Pick<Scope, 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>;

/** The version `scope` runs and its stored manifest, or undefined when no version is on record for it. */
async function runningManifestOf(admin: StateAdmin, actor: PlatformActorId, scope: RunningScope) {
  const [versionId] = await runningVersionsOf(admin, actor, [scope]);
  // By id alone: a scope may name its app under the bare spelling of a prefixed slug (#417).
  const version = versionId ? await admin.getVersion(actor, versionId) : undefined;
  return version && { version, manifest: await admin.versionManifest(actor, version.verticalSlug, version.id) };
}

/**
 * The databases the version `scope` runs names by id in its own configuration and `target`, the version it would
 * run, does not, by binding; or null when what it runs cannot be read. The app made each one and every scope of the
 * app shares it; the directory's ledger, which holds the databases the platform makes for a tenant, does not have
 * it. A target that names the same database reaches the same data, whatever it calls the binding.
 */
export async function ownDatabasesLeft(
  admin: StateAdmin, actor: PlatformActorId, scope: RunningScope, target: { slug: string; versionId: string },
): Promise<string[] | null> {
  const databases = (json: string | null | undefined) => storedStateOf(json)?.bindings.filter((b) => b.type === 'd1');
  const own = databases((await runningManifestOf(admin, actor, scope))?.manifest);
  if (!own?.length) return own ? [] : null;
  const reached = new Set(databases(await admin.versionManifest(actor, target.slug, target.versionId))?.map((b) => b.id));
  return own.filter((b) => !b.id || !reached.has(b.id)).map((b) => b.name).sort();
}

/**
 * The classes the serving script `scope` runs on was ever given, by its record; null where a record names the script
 * and not its classes, or nothing names it. Undefined for a scope on a version's own script, which has run no other.
 */
async function scriptClassesOf(admin: StateAdmin, actor: PlatformActorId, { tenantId, vertical, servingRef: ref }: RunningScope): Promise<readonly string[] | null | undefined> {
  if (!ref) return undefined;
  if (!vertical) return null;
  const serving = await admin.verticalServing(actor, vertical);
  if (serving?.ref === ref) return serving.doClasses;
  const major = (await admin.listVerticals(actor)).find((v) => v.slug === vertical)?.earlierMajors?.find((m) => m.ref === ref);
  if (major) return major.doClasses;
  return (await admin.listEnvironments(actor, tenantId, vertical)).find((e) => e.serving?.ref === ref)?.serving?.doClasses ?? null;
}

/**
 * What a move of `scope` leaves on the script it runs on that its running version does not show: the classes an
 * earlier version gave that script and the running one no longer declares. A script keeps every class it was given,
 * with what it holds. Undefined when there is none.
 */
export async function classesLeftBy(admin: StateAdmin, actor: PlatformActorId, scope: RunningScope): Promise<MoveUnheld['classesLeft']> {
  const recorded = await scriptClassesOf(admin, actor, scope);
  if (recorded === undefined) return undefined;
  const running = await runningManifestOf(admin, actor, scope);
  const parsed = storedStateOf(running?.manifest);
  // By its registered slug: a scope may name its app under the bare spelling (#417), which nobody owns.
  const at = { vertical: running?.version.verticalSlug ?? scope.vertical!, script: scope.servingRef! };
  if (recorded === null || !parsed) return { ...at, classes: null };
  const declared = new Set([...(parsed.doClasses ?? []), ...parsed.bindings.filter((b) => !b.script_name).map((b) => b.class_name)]);
  const classes = [...new Set(recorded)].filter((cls) => !declared.has(cls) && !PLATFORM_CLASSES.has(cls)).sort();
  return classes.length > 0 ? { ...at, classes } : undefined;
}

/** What a push's notes say of the classes its move left (`classesLeftBy`), for the scope moved and, by its id, each that followed it. */
export const classesLeftNotes = (moved: readonly (MoveUnheld & { scopeId?: string })[]): string[] => moved.flatMap(({ classesLeft: left, scopeId }) => left
  ? [`Left behind: ${left.classes ? `what ${left.classes.join(', ')} holds, which an earlier version declared` : 'what an earlier version may have kept in a class of its own'}, stays on the script ${scopeId ? `its child ${scopeId}` : 'it'} left (${left.script}).`]
  : []);

/**
 * {@link InstallNotMovable} for a move of `scope` onto another app that would leave `left` behind without its caller
 * having named each class (`named`), or undefined. A name that is not among them is refused too, so a mistyped one is seen.
 */
export function classesNotNamedRefusal(scope: Pick<Scope, 'id' | 'vertical'>, left: MoveUnheld['classesLeft'], named: readonly string[]): InstallNotMovable | undefined {
  if (left && !left.classes) return new InstallNotMovable(scope.id, `which classes the script it runs on, '${left.script}', was given could not be read`);
  const classes = left?.classes ?? [];
  const unknown = named.filter((cls) => !classes.includes(cls));
  if (unknown.length > 0) {
    return new InstallNotMovable(scope.id, `\`leaveClasses\` names ${unknown.join(', ')}, and only a class an earlier version gave its script, and the version it runs no longer declares, is left behind that way`);
  }
  const unnamed = classes.filter((cls) => !named.includes(cls));
  if (unnamed.length === 0) return undefined;
  return new InstallNotMovable(
    scope.id,
    `an earlier version of '${scope.vertical}' gave its script '${left!.script}' state the platform cannot move (${unnamed.join(', ')}). ` +
      'To move it and leave what is there behind, name each of these in `leaveClasses`',
  );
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
