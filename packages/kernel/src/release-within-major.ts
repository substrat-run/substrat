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
 *     private when it was pushed, whose artifacts the control plane did not keep) is not judged:
 *     the rule starts at the first version that recorded them. Judging it as unrankable would
 *     refuse every listed app's next promote until it shipped a new major.
 *   - **A head that recorded none** cannot be ranked, so it is major.
 *   - **A new major** is a head whose semver major is greater than the base's. A label that is
 *     not semver has no major to read, so it never goes to a new major.
 *   - **A rollback** is a promote like any other: an older version over the current one, ranked by
 *     the same rules. Rolling back what a release added removes it from the installs that already
 *     use it, which ranks major, and is refused within the major.
 *   - **An artifact the classifier cannot open** (not JSON) cannot be ranked, so it is major.
 *   - **No acknowledgement passes it.** K-65 states no override, and none is invented here.
 *
 * Until a serving script per major exists (#3539, part 2), a promote that goes to a new major
 * still replaces what every install runs, as every promote does today. The refusal says so.
 */
import { releaseArtifacts, substratError, type ReleaseArtifacts } from '@substrat-run/contracts';

/** One ranked change, as the classifier reports it. Structural, so the kernel imports no classifier. */
export interface RankedReleaseChange {
  readonly level: 'patch' | 'minor' | 'major';
  readonly artifact: string;
  readonly path: string;
  readonly detail: string;
}

/** The classifier's verdict on two sets of artifacts: `classify` from `@substrat-run/model-view/bump`. */
export type ReleaseClassifier = (
  base: ReleaseArtifacts,
  head: ReleaseArtifacts,
) => { readonly bump: 'none' | 'patch' | 'minor' | 'major'; readonly changes: readonly RankedReleaseChange[] };

/** One side of a promote: the version id, its label, and its stored manifest. */
export interface ReleaseSide {
  readonly id: string;
  readonly version: string;
  readonly manifestJson: string | null;
}

/** The `reason` a refusal carries, so a client can tell it from the promote's other conflicts. */
export const BREAKING_WITHIN_MAJOR_REASON = 'breaking_within_major';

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

/**
 * The sentence a promote of `head` over `base` is refused with, when the vertical is listed, or
 * `null` when K-65 lets it through. `base` is what the channel names now (`null`: a first promote).
 */
export function releaseWithinMajorRefusal(input: {
  readonly vertical: string;
  readonly base: ReleaseSide | null;
  readonly head: ReleaseSide;
  readonly classify: ReleaseClassifier;
}): string | null {
  const { vertical, base, head, classify } = input;
  if (!base || base.id === head.id) return null;
  const baseArtifacts = releaseArtifactsOf(base.manifestJson);
  if (!baseArtifacts) return null;
  const baseMajor = majorOf(base.version);
  const headMajor = majorOf(head.version);
  if (baseMajor !== null && headMajor !== null && headMajor > baseMajor) return null;

  const subject = `promoting ${head.version} over ${base.version} of listed vertical '${vertical}'`;
  const wayOut = (() => {
    if (baseMajor === null) {
      return `Its current version label '${base.version}' is not semver, so no major can be read from it: label releases ` +
        `with semver (MAJOR.MINOR.PATCH), or keep the change additive.`;
    }
    const next = `${baseMajor + 1}.0.0`;
    if (headMajor === null) {
      return `The label '${head.version}' is not semver, so it does not go to a new major: release the change as ${next}, ` +
        `or keep it additive.`;
    }
    return `Release it as a new major (${next}), or keep the change additive.`;
  })();
  const tail =
    ' No acknowledgement passes this refusal. Until each major is served by a script of its own, a new major still ' +
    'replaces what every install runs.';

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
    ranked = classify(baseArtifacts, headArtifacts);
  } catch (e) {
    // An artifact the classifier cannot open (not JSON, not an object) cannot be ranked either.
    const why = e instanceof Error ? e.message : String(e);
    return (
      `${subject} is refused: the change cannot be ranked (${why}), and what cannot be ranked is major (K-65). ` +
      `${wayOut}${tail}`
    );
  }
  if (ranked.bump !== 'major') return null;
  const majors = ranked.changes.filter((c) => c.level === 'major');
  const named = majors.slice(0, NAMED).map((c) => `${c.artifact} ${c.path}: ${c.detail}`);
  const more = majors.length > NAMED ? `; and ${majors.length - NAMED} more` : '';
  return (
    `${subject} is refused: the change ranks major by the rules \`substrat changeset\` writes with, and a listed app ` +
    `takes no breaking change within its major (K-65), because every install follows it. Ranked major: ` +
    `${named.join('; ')}${more}. ${wayOut}${tail}`
  );
}

/** The refusal itself: `conflict`, carrying {@link BREAKING_WITHIN_MAJOR_REASON}. */
export function breakingWithinMajorRefusal(message: string): Error {
  return substratError('conflict', message, { reason: BREAKING_WITHIN_MAJOR_REASON });
}
