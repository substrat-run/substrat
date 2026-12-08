/**
 * Production is only ever moved to a RELEASE. A version label with a semver prerelease part
 * (`0.23.1-pr-1048.2` from a PR preview, `1.4.0-test.12` from the test environment,
 * `0.0.0-studio.<ulid>` from the builder studio) is a preview or test build: pushed, built and
 * possibly admitted, but never the next version a surface offers for prod.
 *
 * Read off the label alone, since that is the one thing every version carries. A label that is
 * not semver at all (the registry takes whatever a builder pushes, a git sha included) has no
 * prerelease part, so it is not one; build metadata (`1.0.0+sha`) is not a prerelease either.
 */
export function isPrereleaseVersion(label: string): boolean {
  return /^v?\d+\.\d+\.\d+-/.test(label.trim());
}
