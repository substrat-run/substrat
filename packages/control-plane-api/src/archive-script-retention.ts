import { channelHistoryEntry, type AppEnvironment, type ChannelHistoryEntry, type PlatformActorId, type Scope, type Vertical, type VerticalVersion } from '@substrat-run/contracts';
import { isLiveCopyState, type HostAdmin, type ScopeScriptCopy } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { BrokerScriptHeld } from './broker-script-hold.js';
import { MOVED_FROM_NAMES_PER_READ, movedFromHolds, movedFromRefusal, unrecordedMovesRefusal } from './moved-from-scripts.js';
import { settleRecordsGoneWithScript } from './scope-copy-cleanup.js';
import { deploymentRefFor, deploymentRefProblem, type DeleteVerticalScriptFn } from './deploy.js';
import { classesHeldRefusal, scriptClassesHeld, type ReadScriptBindingsFn } from './uncarried-state.js';
import { ScriptMissingError } from './wfp.js';

/**
 * The archive-script retention. Every push uploads a script of its own for the version
 * (`deploymentRefFor`, `<stem>-<ulid>`), and K-33 keeps it as the bundle store a later serve reads the
 * version's modules from. Nothing deleted one, so the dispatch namespace grew by every push, and each
 * script over the namespace's included count is billed. The retention deletes an archive script once
 * nothing can need it, records it on the version (`bundlePrunedAt`), and every upload from that
 * version's archive then refuses with `bundlePrunedRefusal` instead of failing on a missing script.
 *
 * The owner's rule (2026-12-21): a script is kept for {@link ARCHIVE_SCRIPT_GRACE_DAYS} days after its
 * push, and the versions of the last {@link ARCHIVE_SCRIPT_KEEP_PROMOTED} promotions of each channel
 * are kept whatever their age, so a backout always has its bundle. A history row this release cannot
 * read, one on a retired channel, keeps every version it names, whatever its age or rank.
 *
 * A script that declares a Durable Object class of the app's own which the serving script does not carry is
 * kept too, and so is one whose classes cannot be read ({@link classesHeldRefusal}).
 */
export const ARCHIVE_SCRIPT_GRACE_DAYS = 14;
export const ARCHIVE_SCRIPT_KEEP_PROMOTED = 5;
/** How many archive scripts one scheduled pass deletes at most. */
export const ARCHIVE_SCRIPT_DELETES_PER_PASS = 25;
/** How many apps one scheduled pass visits at most. */
export const ARCHIVE_SCRIPT_APPS_PER_PASS = 4;
/**
 * How many archive scripts of one app a pass reads the classes of, at most, so at most this times
 * {@link ARCHIVE_SCRIPT_APPS_PER_PASS} a pass. Each costs two reads, its version's manifest and its bindings; the
 * serving script's bindings are one more per app. Later visits of the app read the next ones.
 */
export const ARCHIVE_SCRIPTS_READ_PER_APP = 10;
/**
 * How long after its mark a version stays a candidate. The sweep marks first and deletes after, so a
 * marked version whose delete failed, or that a hold read after the mark kept, is tried again on later
 * visits for this long; past it, a version already pruned costs no delete call per visit.
 */
export const ARCHIVE_SCRIPT_RETRY_DAYS = 7;
/**
 * The subrequests one scheduled pass of the retention may spend: every directory call and every delete
 * counts. The phase shares its invocation (1000 on the paid plan) with every other phase, and the store
 * rebuild already takes 500 of them. The holds are read per scope of an app (its copy ledger), so an app
 * whose read would not fit what is left is skipped, and said to be.
 */
export const ARCHIVE_SCRIPT_PASS_SUBREQUESTS = 150;

/** What a guard reads of one app. Read once per app, for every candidate version of it. */
export interface ArchiveScriptHolds {
  /** The app's serving record: the version production runs, and its earlier majors'. */
  readonly vertical: Pick<Vertical, 'servingRef' | 'servingVersionId' | 'earlierMajors'>;
  /** The version ids of the last {@link ARCHIVE_SCRIPT_KEEP_PROMOTED} promotions of each channel. */
  readonly recentlyPromoted: ReadonlySet<string>;
  /** The version ids named by history rows that fail today's schema. */
  readonly unreadablyPromoted: ReadonlySet<string>;
  /** Every scope of the app, in every tenant and status; a reaped one holds nothing. */
  readonly scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status' | 'servingRef' | 'verticalVersionId' | 'provisionedVersionId'>[];
  /** The owner tenant's named environments. */
  readonly environments: readonly Pick<AppEnvironment, 'serving' | 'earlierMajors'>[];
  /** Every copy-ledger entry of the app's scopes, in any state. */
  readonly copies: readonly Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'state'>[];
  /** Track B: the versions the app's scripts go back through from the platform's host (`ScriptScopeForm.wayBack`). */
  readonly wayBacks: ReadonlySet<string>;
}

/**
 * Whether a version's own archive script may be deleted, and the one place that decides it. Deleting a
 * script deletes every Durable Object class it defines with their storage, and nothing brings that
 * back, so a script goes only when every condition below holds. Null when it may go; otherwise the
 * reason it stays.
 *
 * - **It is this version's archive script.** Its name is exactly `deploymentRefFor(slug, version.id)`,
 *   so a serving script (`<stem>`), a major's (`_m<N>`) or an environment's (`_e<ulid>`) is never one.
 * - **It is not pruned already**, and no admission waits on the version.
 * - **Production does not run it**: not the serving version, not an earlier major's, and not named by
 *   either's script.
 * - **No scope holds it.** No scope of the app in any status but `reaped` is served from it, bound to
 *   the version or provisioned at it. Archived and suspended scopes keep their data, so they count.
 * - **No environment names it**, as its serving script or a script it left for a newer major.
 * - **No script goes back through it**: none that runs the platform's host names it as its way back.
 * - **No copy is left on it, and no living scope was moved from it.** No copy-ledger entry names it in any
 *   state but `done`, nor in any state for a scope not reaped ({@link movedFromRefusal}). A scope that has
 *   since moved to another app is not in these holds; the pass asks for those by script name before a delete.
 *   A script older than what the ledger covers stays ({@link unrecordedMovesRefusal}).
 * - **No unreadable history row names it** ({@link ArchiveScriptHolds.unreadablyPromoted}).
 * - **It is past its grace**: pushed more than {@link ARCHIVE_SCRIPT_GRACE_DAYS} days ago.
 * - **It is not a recent rollback point**: its version is not among the last
 *   {@link ARCHIVE_SCRIPT_KEEP_PROMOTED} promotions of any channel.
 *
 * These are judged from the directory. For a script they all let go, the pass asks two more of it by name: whether
 * a scope of any app was moved from it ({@link movedFromHolds}), and which data classes of the app's own it
 * declares ({@link classesHeldRefusal}). Either keeps it.
 */
export function archiveScriptDeleteRefusal(input: {
  readonly slug: string;
  readonly version: Pick<VerticalVersion, 'id' | 'deploymentRef' | 'admission' | 'createdAt' | 'bundlePrunedAt'>;
  readonly holds: ArchiveScriptHolds;
  readonly now: number;
  readonly graceDays?: number;
  /** The script is deleted already, and only what still needs the version is asked: nothing can be left on it. */
  readonly gone?: boolean;
}): string | null {
  const { slug, version, holds } = input;
  const ref = version.deploymentRef;
  if (!ref) return `version ${version.id} has no archive script`;
  const kept = `the archive script '${ref}' of version ${version.id} is kept`;
  if (ref !== deploymentRefFor(slug, version.id)) return `${kept}: it is not the script a push of '${slug}' uploads for that version`;
  if (version.bundlePrunedAt) return `${kept}: it was pruned on ${version.bundlePrunedAt}`;
  if (version.admission === 'pending') return `${kept}: its admission is pending`;
  const v = holds.vertical;
  if (v.servingVersionId === version.id || v.servingRef === ref) return `${kept}: production runs the version`;
  if ((v.earlierMajors ?? []).some((m) => m.versionId === version.id || m.ref === ref)) return `${kept}: an earlier major runs the version`;
  const scope = holds.scopes.find((s) => s.status !== 'reaped' &&
    (s.servingRef === ref || s.verticalVersionId === version.id || s.provisionedVersionId === version.id));
  if (scope) return `${kept}: the scope ${scope.id} (${scope.status}) is served from it or bound to the version`;
  if (holds.environments.some((e) => e.serving?.ref === ref || (e.earlierMajors ?? []).some((m) => m.ref === ref))) {
    return `${kept}: a named environment serves from it`;
  }
  if (holds.wayBacks.has(version.id)) return `${kept}: it is the way back for a script that took the platform's host`;
  const copy = holds.copies.find((c) => c.scriptRef === ref && isLiveCopyState(c.state));
  if (copy) return `${kept}: a ${copy.state} copy of the scope ${copy.scopeId} is still on it`;
  const moved = input.gone ? null : movedFromRefusal(ref, holds.copies, holds.scopes) ?? unrecordedMovesRefusal(version.createdAt);
  if (moved) return `${kept}: ${moved}`;
  if (holds.unreadablyPromoted.has(version.id)) {
    return `${kept}: the channel history names the version in a row this release cannot read, such as a promotion onto a retired channel`;
  }
  const graceMs = (input.graceDays ?? ARCHIVE_SCRIPT_GRACE_DAYS) * 86_400_000;
  if (input.now - Date.parse(version.createdAt) < graceMs) return `${kept}: it was pushed less than ${input.graceDays ?? ARCHIVE_SCRIPT_GRACE_DAYS} days ago`;
  if (holds.recentlyPromoted.has(version.id)) return `${kept}: the version is among the last ${ARCHIVE_SCRIPT_KEEP_PROMOTED} promotions of a channel`;
  return null;
}

/**
 * The refusal of an upload from a version whose archive script the retention deleted. Promote,
 * backout, an environment's serve and a re-upload of the version's own script all read the archive,
 * and say this instead of failing on a script that is gone. Null while the bundle is kept.
 */
export function bundlePrunedRefusal(
  slug: string,
  version: Pick<VerticalVersion, 'id' | 'version' | 'bundlePrunedAt' | 'deploymentRef'>,
): ControlPlaneError | null {
  // A version is served, bound and promoted by the name derived for it: one whose stored ref differs is not.
  if (deploymentRefProblem(slug, version.id, version.deploymentRef)) {
    return new ControlPlaneError(409, `version ${version.version} (${version.id}) of '${slug}' cannot be served: its deployment ref is not the name derived for this app and version`);
  }
  if (!version.bundlePrunedAt) return null;
  return new ControlPlaneError(
    409,
    `version ${version.version} (${version.id}) of '${slug}' cannot be served: its bundle was deleted on ${version.bundlePrunedAt} ` +
      `by the archive-script retention (a version's archive script is kept ${ARCHIVE_SCRIPT_GRACE_DAYS} days after its push, and while it is among ` +
      `the last ${ARCHIVE_SCRIPT_KEEP_PROMOTED} promotions of a channel). Nothing was uploaded. Push the version again to serve it`,
  );
}

/**
 * The version ids the channel history holds: those of the last `keep` promotions of each channel, and
 * both ids of every row that fails today's schema. Such a row cannot be ranked, so it keeps what it
 * names; dropping it, or failing on it, would respectively free the version or stop the whole read.
 */
async function promotionHoldsOf(
  admin: HostAdmin, actor: PlatformActorId, slug: string, keep = ARCHIVE_SCRIPT_KEEP_PROMOTED,
): Promise<{ recent: Set<string>; unreadable: Set<string> }> {
  const readable: ChannelHistoryEntry[] = [];
  const unreadable = new Set<string>();
  for (const row of await admin.listStoredChannelHistory(actor, slug)) {
    const entry = channelHistoryEntry.safeParse(row);
    if (entry.success) readable.push(entry.data);
    else for (const id of [row.versionId, row.fromVersionId]) if (id) unreadable.add(id);
  }
  const perChannel = new Map<string, string[]>();
  for (const entry of readable.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))) {
    const ids = perChannel.get(entry.channel) ?? [];
    if (ids.length < keep && !ids.includes(entry.versionId)) ids.push(entry.versionId);
    perChannel.set(entry.channel, ids);
  }
  return { recent: new Set([...perChannel.values()].flat()), unreadable };
}

/** Every version id the channel history holds ({@link promotionHoldsOf}). */
export async function recentlyPromotedVersions(
  admin: HostAdmin, actor: PlatformActorId, slug: string, keep = ARCHIVE_SCRIPT_KEEP_PROMOTED,
): Promise<Set<string>> {
  const { recent, unreadable } = await promotionHoldsOf(admin, actor, slug, keep);
  return new Set([...recent, ...unreadable]);
}

/** Every copy-ledger entry of the given scopes, read scope by scope; null where that takes over `most` reads, never a part. */
async function heldCopies(
  admin: HostAdmin, actor: PlatformActorId, scopes: readonly Pick<Scope, 'id' | 'tenantId'>[], most: number,
): Promise<ScopeScriptCopy[] | null> {
  // Paged per scope: the ledger's cursor is only a position within one scope's entries, and both
  // hosts refuse it without one. A reaped scope's are never read: deleting the script is how a copy a reap
  // stranded ends (#5537).
  const out: ScopeScriptCopy[] = [];
  let reads = 0;
  for (const scope of scopes) {
    let after: { scriptRef: string; moveId: string } | undefined;
    for (;;) {
      if (++reads > most) return null;
      const page = await admin.listScopeScriptCopies(actor, { tenantId: scope.tenantId, scopeId: scope.id, limit: 100, ...(after ? { after } : {}) });
      out.push(...page);
      const last = page[page.length - 1];
      if (page.length < 100 || !last) break;
      after = { scriptRef: last.scriptRef, moveId: last.moveId };
    }
  }
  return out;
}

const environmentsOf = async (admin: HostAdmin, actor: PlatformActorId, vertical: Vertical): Promise<readonly AppEnvironment[]> =>
  vertical.ownerTenant ? admin.listEnvironments(actor, vertical.ownerTenant, vertical.slug) : [];

/** Every script the app or one of its environments is served from, and each earlier major's: one record is read for each. */
function servedScriptsOf(vertical: Vertical, environments: readonly AppEnvironment[]): ReadonlySet<string> {
  const refs = [vertical.servingRef, ...(vertical.earlierMajors ?? []).map((m) => m.ref), ...environments.flatMap((e) => [e.serving?.ref, ...(e.earlierMajors ?? []).map((m) => m.ref)])];
  return new Set(refs.filter((ref): ref is string => !!ref));
}

/** Everything the guard reads of one app. */
export async function archiveScriptHoldsOf(
  admin: HostAdmin, actor: PlatformActorId, vertical: Vertical,
  /** The app's scopes and its environments when the caller already read them. */
  read?: { readonly scopes: readonly Scope[]; readonly environments: readonly AppEnvironment[] },
): Promise<ArchiveScriptHolds> {
  return (await holdsWithin(admin, actor, vertical, read, Number.POSITIVE_INFINITY))!;
}

/** The same, or null where the ledger takes over `most` reads. */
async function holdsWithin(
  admin: HostAdmin, actor: PlatformActorId, vertical: Vertical, read: { readonly scopes: readonly Scope[]; readonly environments: readonly AppEnvironment[] } | undefined, most: number,
): Promise<ArchiveScriptHolds | null> {
  const scopes = read?.scopes ?? await admin.listScopes(actor, { vertical: vertical.slug });
  const environments = read?.environments ?? await environmentsOf(admin, actor, vertical);
  const promoted = await promotionHoldsOf(admin, actor, vertical.slug);
  const wayBacks = new Set<string>();
  for (const ref of servedScriptsOf(vertical, environments)) {
    const back = (await admin.scriptScopeForm?.(actor, ref))?.wayBack;
    if (back) wayBacks.add(back);
  }
  const copies = await heldCopies(admin, actor, scopes.filter((s) => s.status !== 'reaped'), most);
  return copies && {
    vertical,
    recentlyPromoted: promoted.recent,
    unreadablyPromoted: promoted.unreadable,
    scopes,
    environments,
    copies,
    wayBacks,
  };
}

/** What one pass of the retention did. */
export interface ArchiveScriptPass {
  readonly mode: 'report' | 'delete';
  /** The apps the pass visited, by slug. */
  readonly visited: string[];
  /** The archive scripts every guard let go. In `report` mode none of them is deleted. */
  candidates: number;
  /** Let go by the directory, and its own classes not read this visit: no candidate until a later one reads them. */
  unread: number;
  /** The scripts deleted (their versions marked first), in `delete` mode. */
  readonly deleted: string[];
  /** A delete that failed, its version marked and left for a later pass within the retry window. */
  readonly failed: { ref: string; error: string }[];
  /**
   * Let go by the app's own directory rows, then kept, and why: a scope was moved from it, or it declares a class
   * of the app's own that the serving script does not carry or that could not be read. Also one marked and then kept,
   * its mark taken back: a hold read after the mark (a bind or preview that landed before it) still needs the
   * script, or its delivery broker is being moved or is shut. A later pass judges the version from scratch.
   */
  readonly held: { ref: string; reason: string }[];
  /** Apps whose holds would not fit what was left of the pass's subrequest budget, left for a later pass. */
  readonly skipped: string[];
  /** The subrequests the pass spent. */
  subrequests: number;
}

/**
 * One scheduled pass of the retention: a few apps, in an order that turns with `rotation`, so every
 * app is visited within a few hours, and at most `deletesPerPass` deletes. In `report` mode nothing is
 * deleted and nothing is written: the pass counts what the guards would let go and names what they hold.
 *
 * Each script is deleted first and its version marked after, so a mark never names a script that is
 * still there: a delete that fails leaves the version unmarked and asked again, and a mark that fails
 * after a delete is made by the next pass (the delete then answers `deleted: false`). The guard's
 * reads are the pass's own, made seconds before the delete.
 */
export async function pruneArchiveScripts(
  deps: { readonly admin: HostAdmin; readonly actor: PlatformActorId; readonly deleteScript: DeleteVerticalScriptFn; readonly readBindings: ReadScriptBindingsFn; readonly now: number },
  opts: {
    readonly mode: 'report' | 'delete';
    readonly rotation: number;
    readonly appsPerPass?: number;
    readonly deletesPerPass?: number;
    readonly graceDays?: number;
    readonly subrequests?: number;
  },
): Promise<ArchiveScriptPass> {
  const { actor } = deps;
  const pass: ArchiveScriptPass = { mode: opts.mode, visited: [], candidates: 0, unread: 0, deleted: [], failed: [], held: [], skipped: [], subrequests: 0 };
  // Every directory call the pass makes is counted against its budget.
  const admin = new Proxy(deps.admin, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => { pass.subrequests++; return (value as (...a: unknown[]) => unknown).apply(target, args); };
    },
  });
  // The delete, and the hold its deleter takes and drops around it (`brokerSafeDeleter`).
  const deleteScript: DeleteVerticalScriptFn = (ref) => { pass.subrequests += 3; return deps.deleteScript(ref); };
  const readBindings: ReadScriptBindingsFn = (ref) => { pass.subrequests++; return deps.readBindings(ref); };
  /** The app's own classes on the script it is served from, or null when they cannot be read. An app served from none carries none. */
  const servingClasses = async (ref: string | null | undefined) => {
    if (!ref) return { ref: null, classes: [] };
    return { ref, classes: await readBindings(ref).then((bindings) => scriptClassesHeld(ref, bindings), () => null) };
  };
  const budget = opts.subrequests ?? ARCHIVE_SCRIPT_PASS_SUBREQUESTS;
  const appsPerPass = opts.appsPerPass ?? ARCHIVE_SCRIPT_APPS_PER_PASS;
  const deletesPerPass = opts.deletesPerPass ?? ARCHIVE_SCRIPT_DELETES_PER_PASS;
  const verticals = [...(await admin.listVerticals(actor))].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  if (!verticals.length) return pass;
  // Each pass takes the NEXT `appsPerPass` apps, so consecutive passes visit disjoint apps and a
  // cycle over N apps takes ⌈N / appsPerPass⌉ passes.
  const n = verticals.length;
  const start = (((opts.rotation * appsPerPass) % n) + n) % n;
  // The apps of a pass share its budget, so the first is the one always judged. Where the app count shares a
  // divisor with the group, an app would keep its place for good: the order turns, so that over any `group`
  // visits in a row each app is first at least once.
  const group = Math.min(appsPerPass, n);
  let places = group;
  for (let rest = n; rest;) [places, rest] = [rest, places % rest];
  const turn = Math.floor(opts.rotation / (n / places)) % places;
  const graceOpt = opts.graceDays !== undefined ? { graceDays: opts.graceDays } : {};
  const graceMs = (opts.graceDays ?? ARCHIVE_SCRIPT_GRACE_DAYS) * 86_400_000;
  const retryMs = ARCHIVE_SCRIPT_RETRY_DAYS * 86_400_000;
  // The guard judged as if unmarked: a marked version is retried here only within its retry window.
  const refusal = (slug: string, version: VerticalVersion, holds: ArchiveScriptHolds) =>
    archiveScriptDeleteRefusal({ slug, version: { ...version, bundlePrunedAt: null }, holds, now: deps.now, ...graceOpt });
  for (let k = 0; k < group; k++) {
    const i = (k + turn) % group;
    if (pass.deleted.length + pass.failed.length >= deletesPerPass) break;
    const vertical = verticals[(start + i) % n]!;
    pass.visited.push(vertical.slug);
    // The cheap filters first: an app whose versions are all young, pending or long pruned reads nothing more.
    // A version marked within the retry window is still a candidate: its delete may have failed.
    const versions = (await admin.listVersions(actor, vertical.slug)).filter((v) =>
      v.deploymentRef && v.admission !== 'pending' && deps.now - Date.parse(v.createdAt) >= graceMs &&
      (!v.bundlePrunedAt || deps.now - Date.parse(v.bundlePrunedAt) < retryMs));
    if (!versions.length) continue;
    const scopes = await admin.listScopes(actor, { vertical: vertical.slug });
    const reading = Math.min(ARCHIVE_SCRIPTS_READ_PER_APP, versions.length);
    // One read of the holds is the environments, the promotions, what each script served from goes back through and
    // one ledger page per live scope. Then the scopes moved from the scripts read, by name, the serving script's
    // bindings, and two reads a script. A delete pass reads all but the last twice (the holds with the app and its
    // scopes again) and spends up to five calls a version (mark, delete between the deleter's own hold and its
    // release, and the undo or the ledger read after the delete), and one a script whose earlier mark is taken back.
    // It deletes as many of the scripts it reads as what is left pays for, and an app that leaves none is a later
    // pass's.
    const live = scopes.filter((s) => s.status !== 'reaped').length;
    let environments: readonly AppEnvironment[] = [];
    const holdsRead = () => live + 3 + servedScriptsOf(vertical, environments).size;
    let read = holdsRead();
    const named = Math.ceil(reading / MOVED_FROM_NAMES_PER_READ) + 1;
    const cost = (of: number) => read + named + 2 * reading + (opts.mode === 'delete' ? read + 2 + named + 5 * of + reading : 0);
    const spent = pass.subrequests;
    const roomLeft = () => {
      let of = Math.min(deletesPerPass - pass.deleted.length - pass.failed.length, reading);
      while (of > 0 && spent + cost(of) > budget) of--;
      return of;
    };
    // Asked before the environments are read too, so an app that is skipped for its size costs nothing more.
    if (roomLeft() > 0) {
      environments = await environmentsOf(admin, actor, vertical);
      read = holdsRead();
    }
    // A scope whose ledger is longer than a page costs more, known only by reading it: read whole within what is
    // left beside one version, or not used.
    const more = budget - spent - cost(1);
    const before = roomLeft() < 1 ? null : await holdsWithin(admin, actor, vertical, { scopes, environments }, live + Math.floor(opts.mode === 'delete' ? more / 2 : more));
    if (!before) {
      pass.skipped.push(vertical.slug);
      continue;
    }
    read = Math.max(read, pass.subrequests - spent);
    const room = roomLeft();
    const chosen = versions.filter((v) => refusal(vertical.slug, v, before) === null);
    // Unmarked first: a version an earlier pass marked is only a retry of a delete that may have failed,
    // and taken oldest-first it would fill every batch for the retry window while new candidates wait.
    const unmarkedFirst = (a: VerticalVersion, b: VerticalVersion) => Number(!!a.bundlePrunedAt) - Number(!!b.bundlePrunedAt);
    const ordered = [...chosen].sort(unmarkedFirst);
    // Each visit of the app reads the next ones, so scripts that are held never keep the rest from being read.
    // An app may be judged only on the one visit in `group` where it is first, so those alone reach every page too.
    const visit = Math.floor((opts.rotation * group + i) / n);
    const pages = Math.ceil(ordered.length / ARCHIVE_SCRIPTS_READ_PER_APP) || 1;
    const from = ((Math.floor(visit / group) + (visit % group) * Math.ceil(pages / group)) % pages) * ARCHIVE_SCRIPTS_READ_PER_APP;
    const page = [...ordered.slice(from), ...ordered.slice(0, from)].slice(0, ARCHIVE_SCRIPTS_READ_PER_APP).sort(unmarkedFirst);
    pass.unread += ordered.length - page.length;
    if (!page.length) continue;
    const moved = await movedFromHolds(admin, actor, vertical.slug, page.map((v) => v.deploymentRef!));
    const serving = await servingClasses(vertical.servingRef);
    const own = new Map<string, readonly string[] | null>();
    const free: VerticalVersion[] = [];
    for (const version of page) {
      const ref = version.deploymentRef!;
      const marked = opts.mode === 'delete' ? version.bundlePrunedAt : null;
      let why = moved.get(ref) ?? null;
      let there = false;
      if (why === null || marked) {
        try {
          const bindings = await readBindings(ref);
          there = true;
          if (why === null) own.set(version.id, scriptClassesHeld(ref, bindings, { manifestJson: await admin.versionManifest(actor, vertical.slug, version.id) }));
        } catch (err) {
          // Marked by an earlier pass and not there: its delete went through, and nothing is left to judge or delete.
          if (version.bundlePrunedAt && err instanceof ScriptMissingError) continue;
        }
        why ??= classesHeldRefusal(own.get(version.id) ?? null, serving);
      }
      if (why === null) {
        free.push(version);
        continue;
      }
      // A script that was seen there and stays can be served again, so an earlier pass's mark is taken back.
      if (marked && there) await admin.clearVersionBundlePruned(actor, vertical.slug, version.id, marked);
      pass.held.push({ ref, reason: `the archive script '${ref}' of version ${version.id} is kept: ${why}` });
    }
    pass.candidates += free.length;
    if (opts.mode !== 'delete') continue;
    const batch = free.slice(0, room);
    if (!batch.length) continue;
    // The mark is the fence: from here a promote, backout, bind, environment serve or preview of the
    // version is refused (the bind by the directory, in the unit that moves the scope), so nothing new
    // can come to run on the script.
    const marked = new Map<string, string>();
    for (const version of batch) {
      if (version.bundlePrunedAt) continue;
      const at = await admin.markVersionBundlePruned(actor, vertical.slug, version.id);
      if (at) marked.set(version.id, at);
    }
    // What landed between the first read and the mark is seen now: it keeps its script, and the
    // version its mark, taken back on the date this pass wrote.
    // The app's serving record is read again too: a promote or serve that moved it before the mark is
    // held, and one after the mark is refused by the directory in the unit that moves it.
    const fresh = (await admin.listVerticals(actor)).find((v) => v.slug === vertical.slug) ?? vertical;
    const after = await archiveScriptHoldsOf(admin, actor, fresh);
    const movedFrom = await movedFromHolds(admin, actor, vertical.slug, batch.map((v) => v.deploymentRef!));
    // What the app is served from may have changed since its classes were read; what an archive script declares has not.
    const servedNow = await servingClasses(fresh.servingRef);
    for (const version of batch) {
      const ref = version.deploymentRef!;
      const kept = refusal(vertical.slug, version, after) ?? movedFrom.get(ref) ?? classesHeldRefusal(own.get(version.id) ?? null, servedNow);
      if (kept !== null) {
        // An earlier pass's mark too: this pass saw the script there.
        const at = marked.get(version.id) ?? version.bundlePrunedAt;
        if (at) await admin.clearVersionBundlePruned(actor, vertical.slug, version.id, at);
        pass.held.push({ ref, reason: kept });
        continue;
      }
      try {
        const { deleted } = await deleteScript(ref);
        // A version an earlier pass marked may already be gone: that delete was the earlier pass's.
        if (deleted || !version.bundlePrunedAt) pass.deleted.push(ref);
        // The script and its storage are gone, so no removed scope's sign-in records are left there.
        await settleRecordsGoneWithScript(admin, actor, vertical.slug, ref, { deleted });
      } catch (err) {
        const at = marked.get(version.id) ?? version.bundlePrunedAt;
        if (err instanceof BrokerScriptHeld && at) {
          // Nothing was sent: the script stands, and is served and judged again once its broker is open.
          await admin.clearVersionBundlePruned(actor, vertical.slug, version.id, at);
          pass.held.push({ ref, reason: err.message });
          continue;
        }
        pass.failed.push({ ref, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return pass;
}
