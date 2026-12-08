/**
 * Production is only ever moved to a RELEASE. A version label with a semver prerelease part
 * (`0.23.1-pr-1048.2` from a PR preview, `1.4.0-test.12` from the test environment,
 * `0.0.0-studio.<ulid>` from the builder studio) is a preview or test build: pushed, built and
 * possibly admitted, but never the next version a surface offers for prod.
 *
 * Read off the label alone, since that is the one thing every version carries. A label that is
 * not semver at all (the registry takes whatever a builder pushes, a git sha included) has no
 * prerelease part, so it is not one; build metadata (`1.0.0+sha`) is not a prerelease either. The
 * whole label must be SemVer: a malformed tail (`1.2.3-`) is no prerelease identifier.
 */
export function isPrereleaseVersion(label: string): boolean {
  return SEMVER_PRERELEASE.test(label.trim());
}

/**
 * A whole SemVer 2.0.0 label that carries a prerelease part: the core, then `-` and dot-separated
 * identifiers (none empty, a numeric one without leading zeros), then optional build metadata. A
 * label that only starts like one (`1.2.3-`, `1.2.3-beta.`) is not a prerelease: the registry
 * admits it as any other label, so it stays offered rather than hidden by a prefix.
 */
const NUM = '(?:0|[1-9]\\d*)';
const PRE_ID = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = '[0-9A-Za-z-]+';
const SEMVER_PRERELEASE = new RegExp(
  `^v?${NUM}\\.${NUM}\\.${NUM}-${PRE_ID}(?:\\.${PRE_ID})*(?:\\+${BUILD_ID}(?:\\.${BUILD_ID})*)?$`,
);
