/**
 * K-65's refusal of a breaking promote of a LISTED app within its major (#3539, part 1), shared by
 * both adapters.
 *
 * A tenant that installed a listed app follows its publisher within a major, so "additive" has to
 * be a mechanism rather than a promise. A promote is ranked by the classifier `substrat changeset`
 * writes with and `lint:changeset-bump` checks (`@substrat-run/model-view/bump`), over the three
 * artifacts of record each version recorded at push (`deployManifest.artifacts`). A removed or
 * narrowed surface is major, and so is anything the classifier cannot rank. A promote ranked major
 * is refused unless it goes to a new major.
 *
 * This module decides; it does not classify. The classifier is handed in, so the kernel — which
 * every vertical bundles — carries no copy of it. Whether the vertical is LISTED is not read here
 * either: each adapter reads it in the unit that moves the channel, as it reads the listing for
 * `unlistedOnly` (#2565), and a private app's promote is not judged.
 *
 * What it rules, and why each:
 *
 *   - **A first promote** has nothing to compare with, and is not judged.
 *   - **A base that recorded no artifacts** (pushed before the field, or by a vertical that was
 *     private when it was pushed, whose artifacts the control plane did not keep) has no model.json,
 *     openapi.json or PERMISSIONS.md to rank by, and those are not judged: the rule for them starts
 *     at the first version that recorded them. Judging it as unrankable would refuse every listed
 *     app's next promote until it shipped a new major. Its manifest is still compared with the
 *     head's, alone, so a plugin that widens what its install review showed ranks major over it too
 *     (D-84, #3615). A base with neither artifacts nor a readable manifest cannot be compared: a
 *     plugin promoted over it is refused as not judgeable, any other app is not judged.
 *     A new major over it is refused all the same: that refusal reads only the version labels.
 *   - **A head that recorded none** cannot be ranked, so it is major.
 *   - **A new major** is a head whose semver major is greater than the base's. A label that is
 *     not semver has no major to read, so it never goes to a new major. A new major is not ranked:
 *     it may break anything, because K-65 serves it from a script of its own, beside the old major,
 *     whose installs stay where they are (#3539 part 2). So it is admitted only where the promote
 *     can serve it that way (`servesMajors`): a dispatch-backed version, on a control plane that
 *     serves in place. Anywhere else it would replace what every install runs, which K-65 forbids,
 *     and it is refused with {@link NEW_MAJOR_UNSERVED_REASON}, as every new major was until each
 *     major had a script (decided on #3539, 2026-11-30). A private app is not judged.
 *   - **A release into an earlier major** (a head whose major is lower than the base's) is refused
 *     with {@link EARLIER_MAJOR_RELEASE_REASON}. The channel names the newest major, so such a
 *     promote would put older code on the newest major's script, under installs whose data has
 *     moved past it. K-65 lets an earlier major take additive releases on its own script, and that
 *     release names the major it goes to (`earlierMajor`, {@link earlierMajorReleaseTarget}): it
 *     never moves the channel, and is ranked against the version that major's script runs, by these
 *     same rules. A promote that names no major is refused rather than read as one, so rolling a new
 *     major back to the previous one never turns into a release into it.
 *   - **A rollback** is a promote like any other: an older version over the current one, ranked by
 *     the same rules. Rolling back what a release added removes it from the installs that already
 *     use it, which ranks major, and is refused within the major.
 *   - **A listed plugin that widens what its install review showed** (a key added to a role or to
 *     `ownerGrants`, a delegation, an imported event, a call target, an outbound host or a connector)
 *     ranks major from the two stored manifests, so the admin sees it at the move to a new major
 *     (D-84, plugin-listing.md §6, #3615). Only an app whose model says `plugin: true` is judged so.
 *   - **An artifact the classifier cannot open** (not JSON) cannot be ranked, so it is major.
 *   - **No acknowledgement passes it.** K-65 states no override, and none is invented here.
 *
 * Both refusals travel as the sentence this module writes, so a host carries a string to the unit
 * that moves the channel (across the control plane's Durable Object call, on the hosted side), and
 * {@link breakingWithinMajorRefusal} turns it into the error with the reason it was written for.
 */
import { earlierMajor, earlierMajors, MAJOR_END_MIN_DAYS, releaseArtifacts, substratError, type EarlierMajor, type ReleaseArtifacts } from '@substrat-run/contracts';

/** One ranked change, as the classifier reports it. Structural, so the kernel imports no classifier. */
export interface RankedReleaseChange {
  readonly level: 'patch' | 'minor' | 'major';
  readonly artifact: string;
  readonly path: string;
  readonly detail: string;
}

/** The classifier's verdict on two sets of artifacts: `classify` from `@substrat-run/model-view/bump`. */
export type ReleaseClassifier = (
  base: ReleaseArtifacts & { readonly manifest?: string | null },
  head: ReleaseArtifacts & { readonly manifest?: string | null },
) => { readonly bump: 'none' | 'patch' | 'minor' | 'major'; readonly changes: readonly RankedReleaseChange[] };

/** One side of a promote: the version id, its label, and its stored manifest. */
export interface ReleaseSide {
  readonly id: string;
  readonly version: string;
  readonly manifestJson: string | null;
}

/** The `reason` a refusal carries, so a client can tell it from the promote's other conflicts. */
export const BREAKING_WITHIN_MAJOR_REASON = 'breaking_within_major';

/**
 * The `reason` a promote of a listed app to a new major carries while no script serves each major
 * (#3539). Its own reason, so a client can tell "this change is breaking" from "no major after the
 * first can be released yet", and so the change that lifts it removes one branch, not a rule.
 */
export const NEW_MAJOR_UNSERVED_REASON = 'new_major_unserved';

/**
 * The words every new-major refusal carries and no other sentence here does, which is how
 * {@link breakingWithinMajorRefusal} tells the two apart from the string a host carried.
 */
const NEW_MAJOR_UNSERVED = 'a new major of a listed app is not released until each major is served by a script of its own';

/**
 * The `reason` a promote of a listed app into a major EARLIER than the one the channel names
 * carries (#3539 part 2): the channel serves the newest major, and an earlier major's own release
 * door is not built yet.
 */
export const EARLIER_MAJOR_RELEASE_REASON = 'earlier_major_release';

/**
 * The words every earlier-major refusal carries, as {@link NEW_MAJOR_UNSERVED} is for its own: a
 * promote over the newest major, and a release that names an earlier major it cannot go to.
 */
const EARLIER_MAJOR_RELEASE = 'a release into an earlier major of a listed app goes only to a major still served on a script of its own';

/** How many ranked-major changes a refusal names before it counts the rest. */
const NAMED = 5;

const SEMVER = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** The semver major of a version label, or `null` when the label is not semver. */
export function majorOf(label: string): number | null {
  const m = SEMVER.exec(label.trim());
  return m ? Number(m[1]) : null;
}

/**
 * The artifacts a stored manifest recorded, or `null` when it recorded none — a manifest that is
 * absent, not JSON, or whose `artifacts` is missing or not the recorded shape.
 */
export function releaseArtifactsOf(manifestJson: string | null): ReleaseArtifacts | null {
  if (!manifestJson) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson);
  } catch {
    return null;
  }
  const parsed = releaseArtifacts.safeParse((raw as { artifacts?: unknown } | null)?.artifacts);
  return parsed.success ? parsed.data : null;
}

/** A stored manifest as an object, or `null` when it is absent, not JSON or not an object. */
function parseObject(manifestJson: string | null): Record<string, unknown> | null {
  if (!manifestJson) return null;
  try {
    const raw: unknown = JSON.parse(manifestJson);
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Whether a stored manifest's model says `plugin: true`: the one app that has an install review to widen. */
function declaresPlugin(manifestJson: string | null): boolean {
  const model = parseObject(manifestJson)?.model;
  return model !== null && typeof model === 'object' && (model as { plugin?: unknown }).plugin === true;
}

/**
 * The sentence a promote of `head` over `base` is refused with, when the vertical is listed, or
 * `null` when K-65 lets it through. `base` is what the channel names now (`null`: a first promote).
 * `servesMajors` says the promote serves a new major from a script of its own, beside the old one
 * (#3539 part 2); without it, a new major is refused.
 */
export function releaseWithinMajorRefusal(input: {
  readonly vertical: string;
  readonly base: ReleaseSide | null;
  readonly head: ReleaseSide;
  readonly classify: ReleaseClassifier;
  readonly servesMajors?: boolean;
}): string | null {
  const { vertical, base, head, classify } = input;
  const servesMajors = input.servesMajors === true;
  if (!base || base.id === head.id) return null;
  const baseMajor = majorOf(base.version);
  const headMajor = majorOf(head.version);
  const subject = `promoting ${head.version} over ${base.version} of listed app '${vertical}'`;
  // Judged before anything is read or ranked: what the release changes does not matter, only which
  // major it goes to.
  if (baseMajor !== null && headMajor !== null && headMajor > baseMajor) {
    // Served beside the old major, whose installs stay on its script: not ranked.
    if (servesMajors) return null;
    return (
      `${subject} is refused: ${head.version} is a new major, and ${NEW_MAJOR_UNSERVED} (K-65, #3539). ` +
      `Released now, it would replace major ${baseMajor} for every install, where K-65 serves the new major beside ` +
      `the old one and lets each tenant choose when to move. Release the change within major ${baseMajor}, keeping it ` +
      `additive. No acknowledgement passes this refusal.`
    );
  }
  if (baseMajor !== null && headMajor !== null && headMajor < baseMajor) {
    const door = servesMajors
      ? ` To release it into major ${headMajor}, on that major's own script, name the major on the promote ` +
        `(\`earlierMajor: ${headMajor}\`, \`substrat promote --earlier-major ${headMajor}\`).`
      : '';
    return (
      `${subject} is refused: ${head.version} is in major ${headMajor}, earlier than major ${baseMajor} the channel ` +
      `serves, and ${EARLIER_MAJOR_RELEASE} (K-65, #3539). Promoted here it would put major ${headMajor}'s code on the ` +
      `script major ${baseMajor} is served from, under installs whose data has moved past it.${door} ` +
      `No acknowledgement passes this refusal.`
    );
  }
  const wayOut = (() => {
    if (baseMajor === null) {
      return `Its current version label '${base.version}' is not semver, so no major can be read from it: label releases ` +
        `with semver (MAJOR.MINOR.PATCH), and keep the change additive.`;
    }
    if (headMajor === null) return `The label '${head.version}' is not semver, so no major can be read from it. Keep the change additive.`;
    return servesMajors
      ? `Keep the change additive, or release it as a new major (${baseMajor + 1}.0.0), served beside major ${baseMajor}.`
      : 'Keep the change additive.';
  })();
  // Never the words of NEW_MAJOR_UNSERVED: they are what tells the two refusals apart.
  const tail = servesMajors
    ? ' No acknowledgement passes this refusal. A breaking change is a new major (K-65).'
    : ' No acknowledgement passes this refusal. A breaking change is a new major (K-65), and until each major is ' +
      'served by a script of its own, a new major is refused too for now.';

  const baseArtifacts = releaseArtifactsOf(base.manifestJson);
  if (!baseArtifacts) {
    // No artifacts to rank the three files by, which is not judged (see the header). The manifests are
    // still there to compare: what a listed plugin's install review showed is read from them alone.
    const baseManifest = parseObject(base.manifestJson);
    if (!baseManifest) {
      // Neither artifacts nor a manifest: whether the head widens what the admin read cannot be told.
      // For a plugin that is a refusal, not a pass; any other app has no install review to widen.
      if (!declaresPlugin(head.manifestJson)) return null;
      return (
        `${subject} is refused: ${base.version} recorded neither model.json, openapi.json and PERMISSIONS.md nor a readable ` +
        `manifest, so what the install review of plugin ${head.version} adds to it cannot be judged, and what cannot ` +
        `be judged is major (K-65, D-84). ${wayOut}${tail}`
      );
    }
    // A head whose manifest cannot be read has nothing to compare: the classifier reads it as "no change",
    // which for a plugin base would pass a release nobody could judge.
    if (!parseObject(head.manifestJson) && declaresPlugin(base.manifestJson)) {
      return (
        `${subject} is refused: ${head.version} recorded no readable manifest, so what the install review of plugin ` +
        `${base.version} showed cannot be compared with it, and what cannot be judged is major (K-65, D-84). ${wayOut}${tail}`
      );
    }
    let widened: ReturnType<ReleaseClassifier>;
    try {
      widened = classify(
        { model: null, openapi: null, permissions: null, manifest: base.manifestJson },
        { model: null, openapi: null, permissions: null, manifest: head.manifestJson },
      );
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      return `${subject} is refused: the change cannot be ranked (${why}), and what cannot be ranked is major (K-65). ${wayOut}${tail}`;
    }
    return widened.bump === 'major' ? majorRefusal(subject, widened, wayOut, tail) : null;
  }

  const headArtifacts = releaseArtifactsOf(head.manifestJson);
  if (!headArtifacts) {
    return (
      `${subject} is refused: version ${head.version} recorded no model.json, openapi.json and PERMISSIONS.md ` +
      `(pushed by a CLI before they were carried, or with a manifest too large to carry them), so the change cannot ` +
      `be ranked, and what cannot be ranked is major (K-65). Push it again with a current CLI. ${wayOut}${tail}`
    );
  }
  let ranked: ReturnType<ReleaseClassifier>;
  try {
    // The stored manifests go beside the three artifacts: a listed plugin that widens what its install
    // review showed ranks major from them (D-84, #3615), and any other app is ranked as before.
    ranked = classify({ ...baseArtifacts, manifest: base.manifestJson }, { ...headArtifacts, manifest: head.manifestJson });
  } catch (e) {
    // An artifact the classifier cannot open (not JSON, not an object) cannot be ranked either.
    const why = e instanceof Error ? e.message : String(e);
    return (
      `${subject} is refused: the change cannot be ranked (${why}), and what cannot be ranked is major (K-65). ` +
      `${wayOut}${tail}`
    );
  }
  return ranked.bump === 'major' ? majorRefusal(subject, ranked, wayOut, tail) : null;
}

/** The sentence for a release ranked major within its major, naming the first few changes. */
function majorRefusal(subject: string, ranked: ReturnType<ReleaseClassifier>, wayOut: string, tail: string): string {
  const majors = ranked.changes.filter((c) => c.level === 'major');
  const named = majors.slice(0, NAMED).map((c) => `${c.artifact} ${c.path}: ${c.detail}`);
  const more = majors.length > NAMED ? `; and ${majors.length - NAMED} more` : '';
  return (
    `${subject} is refused: the change ranks major by the rules \`substrat changeset\` writes with, and a listed app ` +
    `takes no breaking change within its major (K-65), because every install follows it. Ranked major: ` +
    `${named.join('; ')}${more}. ${wayOut}${tail}`
  );
}

/**
 * The refusal itself, for a sentence {@link releaseWithinMajorRefusal} wrote: `conflict`, carrying
 * {@link NEW_MAJOR_UNSERVED_REASON} for a new major, {@link EARLIER_MAJOR_RELEASE_REASON} for a
 * release into an earlier one, and {@link BREAKING_WITHIN_MAJOR_REASON} otherwise.
 */
export function breakingWithinMajorRefusal(message: string): Error {
  const reason = message.includes(NEW_MAJOR_UNSERVED)
    ? NEW_MAJOR_UNSERVED_REASON
    : message.includes(EARLIER_MAJOR_RELEASE)
      ? EARLIER_MAJOR_RELEASE_REASON
      : BREAKING_WITHIN_MAJOR_REASON;
  return substratError('conflict', message, { reason });
}

const DAY_MS = 86_400_000;

/**
 * When a major superseded at `supersededAt` stops being served, by K-65's rule: {@link
 * MAJOR_END_MIN_DAYS} days after, or the later date its publisher stated. A stated date earlier
 * than the floor is not lowered to it silently: {@link majorEndRefusal} refuses it before anything
 * moves, and here the floor wins.
 */
export function majorEndsAt(supersededAt: string, stated?: string | null): string {
  const floor = new Date(Date.parse(supersededAt) + MAJOR_END_MIN_DAYS * DAY_MS).toISOString();
  if (!stated) return floor;
  const at = Date.parse(stated);
  return Number.isNaN(at) || at < Date.parse(floor) ? floor : new Date(at).toISOString();
}

/**
 * Why a publisher's stated end date for the major a release supersedes is refused, or null. It is
 * an instant at least {@link MAJOR_END_MIN_DAYS} days after `now`, the earliest the new major can be
 * served (K-65). Judged before the promote moves anything.
 */
export function majorEndRefusal(stated: string, now: string): string | null {
  const at = Date.parse(stated);
  if (Number.isNaN(at)) return `the stated end of the earlier major, '${stated}', is not a date`;
  const floor = Date.parse(now) + MAJOR_END_MIN_DAYS * DAY_MS;
  if (at < floor) {
    return (
      `the stated end of the earlier major, ${new Date(at).toISOString()}, is earlier than K-65 allows: a major is served ` +
      `at least ${MAJOR_END_MIN_DAYS} days after the next one is released, so no earlier than ${new Date(floor).toISOString()}`
    );
  }
  return null;
}

/**
 * What `setVerticalServing`'s `supersede` names: the major the current serving state was, the instant
 * it is superseded, and its end. The caller stamps `supersededAt` once and derives `endsAt` from that
 * same instant ({@link majorEndsAt}); the adapter records it rather than reading a clock of its own,
 * since two clock reads can differ by a millisecond and leave the end short of K-65's 90 days.
 */
export interface SupersedeMajor {
  readonly major: number;
  readonly supersededAt: string;
  readonly endsAt: string;
}

/**
 * The `supersede` for a new major's first serve at `now`: superseded at that instant, and ending
 * {@link majorEndsAt} from the SAME instant, so the recorded pair is never short of K-65's floor.
 */
export function supersedeMajor(major: number, now: string, stated?: string | null): SupersedeMajor {
  return { major, supersededAt: now, endsAt: majorEndsAt(now, stated) };
}

/**
 * The earlier majors a `verticals.earlier_majors` column holds, oldest first, or none: an absent
 * column, or one that does not parse as the recorded shape, holds none (K-65, #3539 part 2).
 */
export function earlierMajorsOf(json: string | null | undefined): EarlierMajor[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  const parsed = earlierMajors.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

/**
 * The `earlier_majors` column after a new major's first serve supersedes `current` (K-65, #3539
 * part 2): `current` appended as `supersede.major`, superseded at `supersede.supersededAt` and served
 * until `supersede.endsAt`. Shared by both adapters, inside the unit that moves the row. Refused
 * (`precondition_failed`) when nothing is served, when the new serve is on the same script (that is
 * an in-place serve, not a new major), and when the major or the script is already an earlier one:
 * each means the caller judged a row that is not this one. Refused too when `endsAt` is earlier than
 * {@link MAJOR_END_MIN_DAYS} days after `supersededAt`, which K-65 never allows.
 */
export function supersededMajorsJson(input: {
  readonly vertical: string;
  readonly earlierJson: string | null | undefined;
  readonly current: { readonly ref: string | null; readonly versionId: string | null; readonly doClasses: readonly string[]; readonly migrationTag: string | null };
  readonly nextRef: string;
  readonly supersede: SupersedeMajor;
}): string {
  const { vertical, current, nextRef, supersede } = input;
  const refuse = (why: string) =>
    substratError('precondition_failed', `the serve of a new major of '${vertical}' cannot be recorded: ${why}`);
  if (!current.ref || !current.versionId || !current.migrationTag) throw refuse('nothing is served to supersede');
  if (current.ref === nextRef) throw refuse(`the new major is on '${nextRef}', the script it would supersede`);
  const earlier = earlierMajorsOf(input.earlierJson);
  if (earlier.some((m) => m.major === supersede.major || m.ref === current.ref || m.ref === nextRef)) {
    throw refuse(`major ${supersede.major} or its script is already an earlier major`);
  }
  if (Date.parse(supersede.endsAt) < Date.parse(supersede.supersededAt) + MAJOR_END_MIN_DAYS * DAY_MS) {
    throw refuse(`major ${supersede.major} would end ${supersede.endsAt}, under ${MAJOR_END_MIN_DAYS} days after it is superseded at ${supersede.supersededAt}`);
  }
  const entry = earlierMajor.parse({
    major: supersede.major,
    ref: current.ref,
    versionId: current.versionId,
    doClasses: [...current.doClasses],
    migrationTag: current.migrationTag,
    supersededAt: supersede.supersededAt,
    endsAt: supersede.endsAt,
  });
  return JSON.stringify([...earlier, entry]);
}

/**
 * The earlier major a release that names `major` goes to (K-65, #3539): the entry of
 * `verticals.earlier_majors` it is served from, whose version every gate of the promote is judged
 * against in place of the channel's. Refused (`conflict`, {@link EARLIER_MAJOR_RELEASE_REASON}),
 * before anything is ranked or moves:
 *
 *   - **where it cannot be served** on that major's script: a caller that does not serve in place
 *     (`servesMajors`), or a version with no archive script to serve from;
 *   - **a major that is not an earlier one still served**: the newest major is released by a promote
 *     that names none, and a major the app never had, or no longer serves, has no script to go to;
 *   - **a version in another major**, or one whose label is not semver: the label is the major.
 *
 * Nothing is judged at the major's end date, which K-65 does not decide: a release before or after
 * it is admitted alike.
 */
export function earlierMajorReleaseTarget(input: {
  readonly vertical: string;
  readonly earlierJson: string | null | undefined;
  readonly major: number;
  readonly head: { readonly version: string; readonly deploymentRef: string | null };
  readonly servesMajors?: boolean;
}): EarlierMajor {
  const { vertical, major, head } = input;
  const refuse = (why: string) =>
    substratError(
      'conflict',
      `releasing ${head.version} into major ${major} of '${vertical}' is refused: ${why}, and ${EARLIER_MAJOR_RELEASE} ` +
        `(K-65, #3539). No acknowledgement passes this refusal.`,
      { reason: EARLIER_MAJOR_RELEASE_REASON },
    );
  if (input.servesMajors !== true) throw refuse('this promote does not serve a major from a script of its own');
  if (!head.deploymentRef) throw refuse(`version ${head.version} has no archive script to serve it from`);
  const earlier = earlierMajorsOf(input.earlierJson);
  const entry = earlier.find((m) => m.major === major);
  if (!entry) {
    const served = earlier.map((m) => m.major).join(', ');
    throw refuse(
      served
        ? `major ${major} is not an earlier major '${vertical}' still serves (it serves ${served} beside the newest)`
        : `'${vertical}' serves no earlier major: a release into its newest major names none`,
    );
  }
  const headMajor = majorOf(head.version);
  if (headMajor !== major) {
    throw refuse(
      headMajor === null
        ? `the label '${head.version}' is not semver, so no major can be read from it`
        : `${head.version} is in major ${headMajor}, not ${major}`,
    );
  }
  return entry;
}

/**
 * The `earlier_majors` column once a release into an earlier major has been served on its script
 * (K-65, #3539): the entry for `major` names `next`'s version, class set and migration tag; its
 * script, its supersede and its end are kept, and every other entry is untouched. Shared by both
 * adapters, inside the unit that writes the row. A compare-and-set: refused (`precondition_failed`)
 * when no entry is numbered `major`, when it runs another version, class set or tag than `expected`
 * (the base the upload diffed its migration from), or when `next` names another script.
 *
 * The entry also records the release (`released`): the version the script ran before it and `at`,
 * the instant it landed, which the notice to each install on the major names as its update (K-65).
 * A serve of the version the script already runs moves nothing, so it keeps the release it had.
 */
export function releasedEarlierMajorJson(input: {
  readonly vertical: string;
  readonly earlierJson: string | null | undefined;
  readonly major: number;
  readonly expected: { readonly versionId: string; readonly doClasses: readonly string[]; readonly migrationTag: string };
  readonly next: { readonly ref: string; readonly versionId: string; readonly doClasses: readonly string[]; readonly migrationTag: string };
  /** When the release landed: the host's clock, read in the unit that writes the row. */
  readonly at: string;
}): string {
  const { vertical, major, expected, next } = input;
  const refuse = (why: string) =>
    substratError('precondition_failed', `the release into major ${major} of '${vertical}' cannot be recorded: ${why}`);
  const earlier = earlierMajorsOf(input.earlierJson);
  const at = earlier.findIndex((m) => m.major === major);
  const entry = at < 0 ? undefined : earlier[at]!;
  if (!entry) throw refuse(`major ${major} is not an earlier major it serves`);
  if (next.ref !== entry.ref) throw refuse(`major ${major} is served from '${entry.ref}', not '${next.ref}'`);
  const sameClasses = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && [...a].sort().every((c, i) => c === [...b].sort()[i]);
  if (entry.versionId !== expected.versionId || entry.migrationTag !== expected.migrationTag || !sameClasses(entry.doClasses, expected.doClasses)) {
    throw refuse(`its script's record changed since the release read it (now version ${entry.versionId}); promote again`);
  }
  const released = earlierMajor.parse({
    ...entry,
    versionId: next.versionId,
    doClasses: [...next.doClasses],
    migrationTag: next.migrationTag,
    ...(next.versionId !== entry.versionId ? { released: { fromVersionId: entry.versionId, at: input.at } } : {}),
  });
  return JSON.stringify(earlier.map((m, i) => (i === at ? released : m)));
}

/**
 * SQL for the version a scope's SERVING SCRIPT runs (K-65, #3539 part 2), over a scope row `s`
 * joined to its vertical `vr`: the earlier major's version when `s.serving_ref` is one of
 * `vr.earlier_majors`, else the vertical's current serving version. Every route read joins its
 * serving version through this, so an install left on an earlier major dispatches under that
 * major's declared outbound hosts, peer calls and stores, never the newer major's.
 */
export const SCRIPT_SERVING_VERSION_SQL =
  `COALESCE((SELECT json_extract(em.value, '$.versionId') FROM json_each(vr.earlier_majors) em ` +
  `WHERE json_extract(em.value, '$.ref') = s.serving_ref), vr.serving_version_id)`;

/** SQL: whether `s.serving_ref` is one of `vr.earlier_majors` (the scope runs an earlier major). */
export const ON_EARLIER_MAJOR_SQL =
  `EXISTS (SELECT 1 FROM json_each(vr.earlier_majors) em WHERE json_extract(em.value, '$.ref') = s.serving_ref)`;
