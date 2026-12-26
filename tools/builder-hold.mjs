#!/usr/bin/env node
/**
 * The builder's deploy, held for one release by a person: the repository variable
 * BUILDER_DEPLOY_HELD_FOR names one exact version, and while it equals the version this checkout
 * releases, the builder's deploy is skipped whole (no Worker upload, no image), so the builder
 * already in service stays as it is, its Worker and its image together. Unset, empty or any other
 * version: the builder deploys as always.
 *
 * Clear the variable once the release has gone out. release.yml ends the hold by itself with the
 * next version, but deploy-test reads the version on main, which stays at the held one from the
 * Version packages commit until the next release's, so on TEST the hold otherwise lasts the whole
 * next cycle and every main push skips the builder there.
 *
 *   node tools/builder-hold.mjs          ci.yml (deploy-test) and release.yml, before the builder step
 *
 * The version is the `fixed` group's (.changeset/config.json), read from VERSION_FILE. Writes
 * `held=true|false` to $GITHUB_OUTPUT and, when held, a warning and a line in the job summary.
 * tools/builder-toolchain-wait.mjs reads the same comparison, so a vertical's deploy that would
 * wait for this builder says at once that it is held instead of waiting.
 *
 * Before setting the variable, a person checks that this release's control plane, router and
 * dashboard work beside the builder in service. Compare the builder in service's commit with this
 * release on each of these:
 *
 * 1. The build request the control plane sends the builder (SOURCE_BUILDER, /internal/*) and the
 *    hand-over the builder sends back (the release of a build), and the other control-plane routes
 *    the builder calls (/api/source/github-access, /api/source/github-check-runs, /api/model-usage,
 *    /api/markup-schedule): the same shapes.
 * 2. The switch pairs set in both apps/control-plane/wrangler.jsonc and apps/builder/wrangler.jsonc:
 *    no pair turned on or off on one side only.
 * 3. The migrations the builder reads: none it depends on added or changed.
 * 4. StudioAccess, the dashboard's entrypoint the builder and the control plane both bind
 *    (STUDIO_ACCESS): the interface the builder in service calls, unchanged.
 * 5. builder.Dockerfile and the lockfile: unchanged, or changed in nothing the rest of this release
 *    depends on the builder having.
 * 6. apps/builder itself: nothing the control plane now calls or expects of it.
 * 7. No platform-host build revoked while PLATFORM_HOST is on in any environment.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const VARIABLE = 'BUILDER_DEPLOY_HELD_FOR';
/** A member of the `fixed` group, whose version every member shares. */
export const VERSION_FILE = 'packages/kernel/package.json';

/** Whether the variable holds the builder for this version. Spaces around either are not part of it. */
export function heldFor(variable, version) {
  return String(variable ?? '').trim() === String(version).trim();
}

/** The version this checkout releases. */
export function releaseVersion(root = process.cwd()) {
  return JSON.parse(readFileSync(join(root, VERSION_FILE), 'utf8')).version;
}

/** The line a held run shows, here and in tools/builder-toolchain-wait.mjs. */
export function heldLine(version) {
  return `the builder stays at its earlier version; held for ${version}; clear ${VARIABLE} and re-run to deploy it, and clear it once the release has gone out`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const version = releaseVersion();
  const held = heldFor(process.env[VARIABLE], version);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `held=${held}\n`);
  if (held) {
    console.log(`::warning::${heldLine(version)}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${heldLine(version)}\n`);
  } else {
    console.log(`builder-hold: not held, ${version} deploys the builder`);
  }
}
