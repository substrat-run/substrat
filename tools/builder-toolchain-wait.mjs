#!/usr/bin/env node
/**
 * Wait, bounded, until the hosted source builder builds with at least the CLI and contracts this
 * checkout carries (#3503).
 *
 *   node tools/builder-toolchain-wait.mjs [--attempts 50] [--interval-ms 30000]
 *
 * Reads SUBSTRAT_CP_URL (default https://console.substrat.net/api) and SUBSTRAT_SERVICE_TOKEN.
 *
 * A source build (D-66) runs the CLI the BUILDER was deployed with — `apps/builder/src/build-runner.ts`
 * imports `buildRelease` from it — so the compatibility date, the platform entry and the push gates a
 * build applies are the builder's, not the pushed commit's. release.yml deploys the builder on the same
 * push that runs a vertical's deploy, so without this a release commit's own push could be built by the
 * previous builder, and the deploy claiming to ship the release would not (2026-11-29: ticket0 kept the
 * old `compatibility_date` that way).
 *
 * "At least", not "equal": versions only move forward on main, so a builder ahead of the checkout is a
 * later release, which is what a re-run of an older deploy meets, and is still a builder of this code.
 *
 * Three answers end it at once. Behind-or-unknown waits; caught up proceeds; a control plane that does
 * not advertise `source-builder-toolchain` predates the route and PROCEEDS with a warning, because a
 * plane that cannot answer is not a builder that is behind — refusing there would redden every deploy
 * from this merge until the release carrying the route ships. A 401, or a 403 from a plane that has the
 * route, fails: waiting cannot fix a credential.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { VARIABLE, heldFor, heldLine, releaseVersion } from './builder-hold.mjs';

export const FEATURE = 'source-builder-toolchain';
export const PACKAGES = /** @type {const} */ ({ cli: 'packages/cli', contracts: 'packages/contracts' });

/** `major.minor.patch` as numbers, ignoring a prerelease or build suffix; null when it is not one. */
function parse(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/**
 * The packages the builder is behind on: `[{ name, builder, needed }]`, empty when it has caught up.
 * A version that does not parse counts as behind, since nothing can say it is not.
 */
export function behind(builder, needed) {
  return Object.keys(PACKAGES).flatMap((name) => {
    const have = parse(builder?.[name]);
    const want = parse(needed[name]);
    if (!want) throw new Error(`this checkout's ${name} version ${JSON.stringify(needed[name])} is not major.minor.patch`);
    const caughtUp = have !== null && (have[0] - want[0] || have[1] - want[1] || have[2] - want[2]) >= 0;
    return caughtUp ? [] : [{ name, builder: builder?.[name] ?? null, needed: needed[name] }];
  });
}

/** What one answer from the control plane means: `{ kind: 'ready' | 'wait' | 'unsupported' | 'fail', detail }`. */
export function judge({ status, features, body }, needed) {
  if (status === 401) return { kind: 'fail', detail: 'the control plane did not accept this token (401)' };
  // Before the 403: a plane from before the route refuses a push token any route it does not list.
  if (!features.includes(FEATURE)) {
    return { kind: 'unsupported', detail: `the control plane does not advertise ${FEATURE}, so it cannot say which builder builds this push` };
  }
  if (status === 403) return { kind: 'fail', detail: 'the control plane refused this token the builder versions (403)' };
  if (status === 404) return { kind: 'wait', detail: 'the builder does not report the versions it builds with yet' };
  if (status !== 200) return { kind: 'wait', detail: `the control plane answered ${status}` };
  const lagging = behind(body, needed);
  if (lagging.length === 0) return { kind: 'ready', detail: `the builder builds with cli ${body.cli}, contracts ${body.contracts}` };
  return {
    kind: 'wait',
    detail: `the builder builds with ${lagging.map((l) => `${l.name} ${l.builder ?? '(none)'}`).join(', ')}; this commit carries ${lagging.map((l) => `${l.name} ${l.needed}`).join(', ')}`,
  };
}

async function main() {
  // The builder's deploy is held for this version (tools/builder-hold.mjs), so the builder will not
  // catch up: say so at once rather than wait for it, and stop, so no push is built by the earlier one.
  const version = releaseVersion();
  if (heldFor(process.env[VARIABLE], version)) {
    console.error(`::error::${heldLine(version)}. A push now would be built by that earlier builder, so this one stops without waiting.`);
    process.exit(1);
  }
  const argv = process.argv.slice(2);
  const flag = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? Number(argv[i + 1]) : fallback;
  };
  const attempts = flag('attempts', 50);
  const intervalMs = flag('interval-ms', 30_000);
  const base = (process.env.SUBSTRAT_CP_URL || 'https://console.substrat.net/api').replace(/\/+$/, '');
  const token = process.env.SUBSTRAT_SERVICE_TOKEN;
  if (!token) {
    console.error('::error::SUBSTRAT_SERVICE_TOKEN is not set');
    process.exit(1);
  }
  const needed = Object.fromEntries(
    Object.entries(PACKAGES).map(([name, dir]) => [name, JSON.parse(readFileSync(join(process.cwd(), dir, 'package.json'), 'utf8')).version]),
  );
  let last = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let verdict;
    try {
      const response = await fetch(`${base}/source-builds/toolchain`, {
        headers: { 'x-service-token': token },
        signal: AbortSignal.timeout(30_000),
      });
      const features = (response.headers.get('x-substrat-platform-features') ?? '').split(',').map((f) => f.trim());
      const body = response.status === 200 ? await response.json().catch(() => null) : null;
      verdict = judge({ status: response.status, features, body }, needed);
    } catch (error) {
      verdict = { kind: 'wait', detail: `the control plane did not answer (${error instanceof Error ? error.message : String(error)})` };
    }
    if (verdict.kind === 'ready') {
      console.log(`${verdict.detail}: this commit needs cli ${needed.cli}, contracts ${needed.contracts}`);
      return;
    }
    if (verdict.kind === 'unsupported') {
      console.log(`::warning::${verdict.detail}. This push may be built by a builder older than this commit, as before #3503.`);
      return;
    }
    if (verdict.kind === 'fail') {
      console.error(`::error::${verdict.detail}`);
      process.exit(1);
    }
    last = verdict.detail;
    console.log(`${last} (attempt ${attempt}/${attempts}) — waiting for release.yml's builder deploy`);
    if (attempt < attempts) await new Promise((r) => setTimeout(r, intervalMs));
  }
  const minutes = Math.round((attempts * intervalMs) / 60_000);
  console.error(
    `::error::after ${attempts} attempts (about ${minutes} min) ${last}. A push now would be built by that older builder, so this one stops. ` +
      'Deploy the builder (release.yml\'s "Deploy builder studio" step), then re-run this job.',
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
