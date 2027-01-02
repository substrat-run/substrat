import { storedDeployManifest, unreachedStore, z, type PlatformActorId, type SaidToHoldNoPeople, type Scope, type UnreachedStore, type VerticalVersion } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { PLATFORM_IDENTITY_CLASS } from './platform-entry.generated.js';
import { runningVersionsOf } from './platform-entry.js';
import { listAllScopeScriptCopies, SCOPE_STORAGE_BINDING, versionOnScript } from './scope-copy-cleanup.js';
import { bindsSignInStore, uncarriedClassesOf } from './uncarried-state.js';

/**
 * The storage an app keeps beside its scopes' own: Durable Object classes of its own, and the stores its config binds,
 * which every team of it shares. An erasure asks neither. Judged from the directory alone, for every script the scope
 * runs on or has run on. A move takes the scope's own store away from a script and nothing else, so a script it left
 * counts whatever became of the copy there.
 */

const CLASS_REASON = "an erasure does not ask a storage class of the app's own, so the person may still be in it";
const SHARED_REASON = 'an erasure does not reach a store that every team of the app shares, so the person may still be in it';
export const SHARED_KINDS: ReadonlySet<string> = new Set(['d1', 'kv_namespace', 'r2_bucket', 'analytics_engine', 'queue']);

const storedStorage = z.object({
  bindings: z.array(z.object({ type: z.string(), name: z.string(), class_name: z.string().optional() })),
  sweeperClasses: z.array(z.string()).optional(),
  holdsNoPeople: storedDeployManifest.shape.holdsNoPeople,
});
type StoredStorage = z.infer<typeof storedStorage>;

/** The storage a version's stored manifest declares, or null where it is not on record. */
export const storedStorageOf = (manifestJson: string | null): StoredStorage | null => {
  if (!manifestJson) return null;
  try {
    return storedStorage.safeParse(JSON.parse(manifestJson)).data ?? null;
  } catch {
    return null;
  }
};

/**
 * What a push is told where `holdsNoPeople` names something neither the version nor the script it is served on has, or
 * null. Said and not refused: it may be a binding only an earlier version had.
 */
export function holdsNoPeopleWarning(manifest: unknown, recorded: readonly string[]): string | null {
  const own = storedStorage.safeParse(manifest).data;
  if (!own?.holdsNoPeople) return null;
  const classes = new Set([...recorded, ...((manifest as { doClasses?: string[] }).doClasses ?? []), ...own.bindings.flatMap((b) => b.class_name ?? [])]);
  const bindings = new Set(own.bindings.map((b) => b.name));
  const unknown = [
    ...Object.keys(own.holdsNoPeople.classes ?? {}).filter((name) => !classes.has(name)),
    ...Object.keys(own.holdsNoPeople.bindings ?? {}).filter((name) => !bindings.has(name)),
  ];
  return unknown.length > 0
    ? `\`holdsNoPeople\` names ${unknown.join(', ')}, which neither this version nor the script it is served on has. Right for a binding only an earlier version had; otherwise check the spelling`
    : null;
}

/** The line of a shared store. */
export const sharedStoreOf = (b: { vertical: string; kind: string; binding: string }): UnreachedStore =>
  unreachedStore.parse({ vertical: b.vertical, kind: b.kind, binding: b.binding, reason: SHARED_REASON });

/** A per-version script is named after its version's id (`deploymentRefFor`). */
const VERSION_IN_REF = /-([0-9a-hjkmnp-tv-z]{26})$/;

/** What an erasure of `scope` does not ask of its app's own storage, what the app said of it, and what could not be read. */
export async function unaskedStorageOf(
  admin: HostAdmin, actor: PlatformActorId, scope: Pick<Scope, 'tenantId' | 'id' | 'vertical' | 'verticalVersionId' | 'servingRef'>,
  /** Scripts the erasure found deleted: what their classes held went with them. */
  gone: readonly string[] = [],
): Promise<{ stores: UnreachedStore[]; said: SaidToHoldNoPeople[]; unread: string[] }> {
  const stores: UnreachedStore[] = [];
  const said = new Map<string, SaidToHoldNoPeople>();
  const unread = new Set<string>();
  const answer = () => ({ stores, said: [...said.values()], unread: [...unread] });
  if (!scope.vertical) return answer();

  const [runningId] = await runningVersionsOf(admin, actor, [scope]);
  const running = runningId ? await admin.getVersion(actor, runningId) : undefined;
  const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  const route = scope.servingRef ?? running?.deploymentRef ?? null;
  const refs = new Set([...(route ? [route] : []), ...copies.map((copy) => copy.scriptRef)].filter((ref) => !gone.includes(ref)));
  /** The registry, read once and only for a script neither the app's serving record nor its own name accounts for. */
  let registry: ReturnType<HostAdmin['listVerticals']> | undefined;
  const apps = () => (registry ??= admin.listVerticals(actor));

  const manifests = new Map<string, Promise<StoredStorage | null>>();
  const raw = new Map<string, Promise<string | null>>();
  const jsonOf = (v: VerticalVersion) => raw.get(v.id) ?? raw.set(v.id, admin.versionManifest(actor, v.verticalSlug, v.id)).get(v.id)!;
  const manifestOf = (v: VerticalVersion) => manifests.get(v.id) ?? manifests.set(v.id, jsonOf(v).then(storedStorageOf)).get(v.id)!;

  /** The version on script `ref`, under the app that owns the script: a scope bound to another app since left it there. */
  const versionAt = async (ref: string): Promise<VerticalVersion | undefined> => {
    if (ref === route && running) return running;
    const named = VERSION_IN_REF.exec(ref)?.[1]?.toUpperCase();
    const own = named ? await admin.getVersion(actor, named) : undefined;
    if (own?.deploymentRef === ref) return own;
    const owner = (await apps()).find((a) => a.servingRef === ref || a.earlierMajors?.some((m) => m.ref === ref))?.slug ?? running?.verticalSlug ?? scope.vertical!;
    const id = await versionOnScript(admin, actor, scope.tenantId, owner, ref);
    return id ? admin.getVersion(actor, id) : undefined;
  };
  /** The stored manifest of the version `slug` serves now, or the one the scope runs for an app served by no script of its own. */
  const speaksFor = async (slug: string): Promise<StoredStorage | null> => {
    const id = (await admin.verticalServing(actor, slug))?.versionId;
    const version = id ? await admin.getVersion(actor, id) : running?.verticalSlug === slug ? running : undefined;
    return version ? manifestOf(version) : null;
  };
  /** Every class the script was ever given, where its record keeps them, else null. A version's own script has run that version alone. */
  const recordedAt = async (ref: string, { verticalSlug: slug, deploymentRef }: VerticalVersion): Promise<readonly string[] | null> => {
    const serving = await admin.verticalServing(actor, slug);
    if (serving?.ref === ref) return serving.doClasses;
    if (serving?.earlier?.some((m) => m.ref === ref)) {
      return (await apps()).find((a) => a.slug === slug)?.earlierMajors?.find((m) => m.ref === ref)?.doClasses ?? null;
    }
    const environment = (await admin.listEnvironments(actor, scope.tenantId, slug)).find((e) => e.serving?.ref === ref);
    // Any other script, as an earlier major of an environment, has run versions no record of its classes is kept for.
    return environment ? environment.serving?.doClasses ?? null : deploymentRef === ref ? [] : null;
  };

  for (const ref of refs) {
    const version = await versionAt(ref);
    if (!version) {
      unread.add('which app a script the scope has run on belongs to could not be read');
      continue;
    }
    // The retention deleted the version's own script, and what its classes held went with it.
    if (ref !== route && version.deploymentRef === ref && version.bundlePrunedAt) continue;
    const slug = version.verticalSlug;
    const manifest = await manifestOf(version);
    const declared = uncarriedClassesOf(await jsonOf(version));
    const recorded = await recordedAt(ref, version);
    if (!manifest || !declared || !recorded) unread.add(`the storage '${slug}' declares could not be read`);
    if (!manifest || !declared) continue;
    // A script the scope left runs a version that can say nothing more, so the version its app serves now speaks for it.
    const now = ref === route ? null : await speaksFor(slug);
    const wordFor = (part: 'classes' | 'bindings', name: string) => now?.holdsNoPeople?.[part]?.[name] ?? manifest.holdsNoPeople?.[part]?.[name];
    const scopeClass = manifest.bindings.find((b) => b.name === SCOPE_STORAGE_BINDING && b.type === 'durable_object_namespace')?.class_name;
    // Left out by `uncarriedClassesOf` where it is the scopes' own store or the platform's: known, and asked.
    const known = new Set([...(scopeClass && !declared.includes(scopeClass) ? [scopeClass] : []), ...(manifest.sweeperClasses ?? [])]);
    if (bindsSignInStore(await jsonOf(version))) known.add(PLATFORM_IDENTITY_CLASS);
    const classes = new Set([...declared, ...(uncarriedClassesOf(JSON.stringify({ doClasses: recorded ?? [], bindings: [] })) ?? [])]);
    const note = (name: string, word: string | undefined, store: unknown) => {
      if (word !== undefined) said.set(`${slug} ${name}`, { vertical: slug, name, reason: word });
      else stores.push(unreachedStore.parse(store));
    };
    for (const className of classes) {
      if (!known.has(className)) note(className, wordFor('classes', className), { vertical: slug, kind: 'class', className, reason: CLASS_REASON });
    }
    for (const b of manifest.bindings) {
      if (SHARED_KINDS.has(b.type)) note(b.name, wordFor('bindings', b.name), sharedStoreOf({ vertical: slug, kind: b.type, binding: b.name }));
    }
  }
  return answer();
}
