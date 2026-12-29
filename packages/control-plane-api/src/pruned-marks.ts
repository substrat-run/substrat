import type { PlatformActorId, Vertical, VerticalVersion } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { z } from '@substrat-run/contracts';
import { archiveScriptDeleteRefusal, archiveScriptHoldsOf, type ArchiveScriptHolds } from './archive-script-retention.js';
import { deploymentRefFor } from './deploy.js';

/**
 * Marks the versions whose archive script is ALREADY gone from the dispatch namespace. The retention
 * (`pruneArchiveScripts`) marks a version and then deletes its script; a script deleted any other way
 * leaves its version unmarked, so the catalog offers a rollback nothing can serve and counts a script
 * Cloudflare does not hold. This brings the catalog to what the namespace holds, and only that: it is
 * given a list of names and never a way to delete one.
 */

/** The most versions one request marks, or takes the mark back from. */
export const PRUNED_MARKS_MAX = 100;
export const PRUNED_MARKS_DEFAULT = 25;
/** A version pushed more recently than this is never marked: its upload may still be under way. */
const FRESH_PUSH_MS = 86_400_000;

export const prunedMarksInput = z.object({
  /** Absent or false: nothing is written, and the answer says what would be. */
  apply: z.boolean().default(false),
  limit: z.number().int().min(1).max(PRUNED_MARKS_MAX).default(PRUNED_MARKS_DEFAULT),
}).strict();

export const prunedMarksUndoInput = z.object({
  /** As `marked` answered them: a mark is taken back only while it still carries this date. */
  marks: z.array(z.object({ versionId: z.string().min(1), markedAt: z.string().min(1) }).strict()).min(1).max(PRUNED_MARKS_MAX),
}).strict();

/** Every script name in the dispatch namespace right now. Throws when it cannot show the list is whole. */
export type ListNamespaceScriptsFn = () => Promise<readonly string[]>;

interface Named { readonly versionId: string; readonly ref: string; readonly reason: string }

export interface PrunedMarksResult {
  readonly slug: string;
  readonly applied: boolean;
  /** How many scripts the namespace holds, and how many versions the app has. */
  readonly namespaceScripts: number;
  readonly versions: number;
  /** Versions whose script is still there, that are marked already, or that never had one. */
  readonly present: number;
  readonly alreadyMarked: number;
  readonly withoutArchive: number;
  /** Versions whose script is gone and that nothing holds, before this request marked any. */
  readonly candidates: number;
  /** The versions this request would mark, or tried to, oldest push first. */
  readonly batch: readonly { readonly versionId: string; readonly ref: string }[];
  readonly marked: { readonly versionId: string; readonly markedAt: string }[];
  /** Marked, then taken back: something came to use the version between the first read and the mark. */
  readonly takenBack: Named[];
  /** Script gone, not marked: pushed in the last 24 hours, or not the script a push uploads. */
  readonly excluded: readonly Named[];
  /** Script gone while a channel, production, a scope, an environment, a copy or an admission needs the version. */
  readonly inUseMissing: readonly Named[];
  /** Scripts something is served from that the namespace does not hold. Any one stops the app: nothing is marked. */
  readonly servingMissing: readonly string[];
  /** The error the request stopped at. What `marked` lists stands. */
  stopped: string | null;
}

interface AppUse { readonly holds: ArchiveScriptHolds; readonly channels: ReadonlyMap<string, string> }

async function useOf(admin: HostAdmin, actor: PlatformActorId, vertical: Vertical): Promise<AppUse> {
  const holds = await archiveScriptHoldsOf(admin, actor, vertical);
  const channels = await admin.listChannels(actor, vertical.slug);
  return { holds, channels: new Map(channels.map((c) => [c.versionId, c.channel])) };
}

/**
 * What still needs a version, or null. The retention's own guard without its two waiting rules: the
 * grace and the last promotions keep a script from being deleted, and this one is gone whatever they say.
 * So does a scope's having been moved from it (`gone`).
 */
function useRefusal(slug: string, version: VerticalVersion, use: AppUse, now: number): string | null {
  const channel = use.channels.get(version.id);
  if (channel !== undefined) return `the channel '${channel}' points at version ${version.id}`;
  return archiveScriptDeleteRefusal({
    slug, version: { ...version, bundlePrunedAt: null }, holds: { ...use.holds, recentlyPromoted: new Set() }, now, graceDays: 0, gone: true,
  });
}

/** Every script the app is served from: production, earlier majors, environments, and each scope not reaped. */
function servingRefs(use: AppUse, versions: readonly VerticalVersion[]): Set<string> {
  const { vertical, scopes, environments } = use.holds;
  const refs = [
    vertical.servingRef,
    ...(vertical.earlierMajors ?? []).map((m) => m.ref),
    ...environments.flatMap((e) => [e.serving?.ref, ...(e.earlierMajors ?? []).map((m) => m.ref)]),
    ...scopes.filter((s) => s.status !== 'reaped').map((s) =>
      // A scope of an app with no serving script runs on the script of the version it is bound to.
      s.servingRef ?? (vertical.servingRef ? null : versions.find((v) => v.id === s.verticalVersionId)?.deploymentRef)),
  ];
  return new Set(refs.filter((r): r is string => !!r));
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function markPrunedVersions(
  deps: { readonly admin: HostAdmin; readonly actor: PlatformActorId; readonly scripts: readonly string[]; readonly now: number },
  vertical: Vertical,
  opts: z.output<typeof prunedMarksInput>,
): Promise<PrunedMarksResult> {
  const { admin, actor, now } = deps;
  const { slug } = vertical;
  const versions = await admin.listVersions(actor, slug);
  const scripts = new Set(deps.scripts);
  const use = await useOf(admin, actor, vertical);

  let present = 0;
  let alreadyMarked = 0;
  let withoutArchive = 0;
  const excluded: Named[] = [];
  const inUseMissing: Named[] = [];
  const candidates: VerticalVersion[] = [];
  for (const version of versions) {
    const ref = version.deploymentRef;
    if (!ref) { withoutArchive++; continue; }
    if (version.bundlePrunedAt) { alreadyMarked++; continue; }
    if (scripts.has(ref)) { present++; continue; }
    const named = (reason: string): Named => ({ versionId: version.id, ref, reason });
    if (ref !== deploymentRefFor(slug, version.id)) { excluded.push(named('it is not the script a push uploads for the version')); continue; }
    const inUse = useRefusal(slug, version, use, now);
    if (inUse !== null) { inUseMissing.push(named(inUse)); continue; }
    // Written so that a date that does not parse excludes the version.
    if (!(now - Date.parse(version.createdAt) >= FRESH_PUSH_MS)) { excluded.push(named('it was pushed in the last 24 hours')); continue; }
    candidates.push(version);
  }
  const servingMissing = [...servingRefs(use, versions)].filter((ref) => !scripts.has(ref)).sort();
  const batch = [...candidates].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0)).slice(0, opts.limit);
  const result: PrunedMarksResult = {
    slug, applied: opts.apply && servingMissing.length === 0, namespaceScripts: scripts.size, versions: versions.length,
    present, alreadyMarked, withoutArchive, candidates: candidates.length,
    batch: batch.map((v) => ({ versionId: v.id, ref: v.deploymentRef! })),
    marked: [], takenBack: [], excluded, inUseMissing, servingMissing, stopped: null,
  };
  if (!result.applied || batch.length === 0) return result;

  const marks = new Map<string, string>();
  try {
    for (const version of batch) {
      const at = await admin.markVersionBundlePruned(actor, slug, version.id);
      if (at) marks.set(version.id, at);
    }
  } catch (err) {
    result.stopped = messageOf(err);
  }
  // From its mark on, the directory refuses to move anything onto a version. What landed between the
  // first read and the mark is seen now, and that version's mark is taken back on the date it was given.
  try {
    if (marks.size > 0) {
      const fresh = (await admin.listVerticals(actor)).find((v) => v.slug === slug) ?? vertical;
      const after = await useOf(admin, actor, fresh);
      for (const version of batch) {
        const at = marks.get(version.id);
        const reason = at ? useRefusal(slug, version, after, now) : null;
        if (!at || reason === null) continue;
        if (await admin.clearVersionBundlePruned(actor, slug, version.id, at)) marks.delete(version.id);
        result.takenBack.push({ versionId: version.id, ref: version.deploymentRef!, reason });
      }
    }
  } catch (err) {
    result.stopped ??= messageOf(err);
  }
  result.marked.push(...[...marks].map(([versionId, markedAt]) => ({ versionId, markedAt })));
  return result;
}

export interface PrunedMarksUndoResult {
  readonly slug: string;
  readonly cleared: string[];
  /** Not carrying the date given: not marked, or marked again since. */
  readonly unchanged: string[];
  stopped: string | null;
}

/** Takes marks back, each only while it carries the date it was given. */
export async function undoPrunedMarks(
  deps: { readonly admin: HostAdmin; readonly actor: PlatformActorId },
  slug: string,
  marks: z.output<typeof prunedMarksUndoInput>['marks'],
): Promise<PrunedMarksUndoResult> {
  const result: PrunedMarksUndoResult = { slug, cleared: [], unchanged: [], stopped: null };
  try {
    for (const { versionId, markedAt } of marks) {
      const cleared = await deps.admin.clearVersionBundlePruned(deps.actor, slug, versionId, markedAt);
      (cleared ? result.cleared : result.unchanged).push(versionId);
    }
  } catch (err) {
    result.stopped = messageOf(err);
  }
  return result;
}
