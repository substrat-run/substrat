#!/usr/bin/env node
/**
 * Whether a deploy may go on with the builder already in service, after the builder's own deploy
 * was stopped at its time limit (tools/deploy-try-twice.sh exit 124). ci.yml (deploy-test) and
 * release.yml ask it; any other failure of the builder's deploy never reaches it.
 *
 *   node tools/builder-in-service.mjs <workflow file> <job name>
 *
 * The builder is deployed before the control plane because the control plane calls it (the
 * SOURCE_BUILDER binding's /internal/* routes) and the builder calls the control plane back. An
 * older builder is only safe beside this commit's control plane if neither side of that contract
 * changed since the builder in service was deployed. So:
 *
 * 1. The builder in service is the one the last run of this workflow on main deployed: the newest
 *    completed run whose job has a successful "Builder deployed" step, or, for a run from before
 *    that step existed, a successful builder deploy step. A deploy by hand is not seen, so after
 *    one this answers as if the workflow's last deploy were in service.
 * 2. Since that run's commit, nothing changed under INTERFACE: the builder itself, its image, and
 *    the control plane's modules that call it or that it calls.
 *
 * Exit 0: unchanged, the deploy may go on. Exit 1: changed. Exit 2: not known (no such run in the
 * last RUNS, the API or git failed). Only 0 lets the deploy go on.
 *
 * What it does not see: the control plane's route handlers the builder calls back (in api.ts,
 * /api/source/*, /verticals/:slug/builds/:id/release, /source-builds/*). api.ts changes in nearly
 * every commit, so a path check over it would refuse nearly always. The builder's toolchain (the
 * CLI and packages built into its image) is not compared either: an older one builds as an older
 * CLI pushes, which the control plane accepts, and a vertical's deploy waits for the new one
 * (tools/builder-toolchain-wait.mjs).
 *
 * Reads GH_TOKEN (actions: read), GITHUB_REPOSITORY and GITHUB_API_URL.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const INTERFACE = [
  'apps/builder',
  'builder.Dockerfile',
  '.dockerignore',
  'apps/control-plane/src/project-clone.ts',
  ...[
    'build-token', 'builder-sandbox-objects', 'builder-turns', 'built-version', 'scope-builder-token',
    'source-builds', 'studio-builder', 'studio-install', 'studio-record-backfill', 'studio-sign-in',
    'tenant-studio-end',
  ].map((m) => `packages/control-plane-api/src/${m}.ts`),
];

/** How many completed runs, newest first, are searched for the builder's last deploy. */
export const RUNS = 30;

export const MARKER = 'Builder deployed';

/**
 * The commit of the builder this job last deployed, from one run's jobs, or `undefined` when the run
 * did not deploy it (or ran no such job). `null` means: decided, not deployed.
 */
export function deployedIn(jobs, jobName) {
  const job = jobs.find((j) => j.name === jobName);
  if (!job) return undefined;
  const steps = job.steps ?? [];
  const marker = steps.find((s) => s.name === MARKER);
  if (marker) return marker.conclusion === 'success' ? job.head_sha : null;
  const deploy = steps.find((s) => /builder/i.test(s.name));
  if (!deploy) return undefined;
  return deploy.conclusion === 'success' ? job.head_sha : null;
}

async function api(path) {
  const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const res = await fetch(`${base}${path}`, {
    headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status}`);
  return res.json();
}

async function main([workflow, jobName]) {
  if (!workflow || !jobName) {
    console.error('usage: builder-in-service.mjs <workflow file> <job name>');
    return 2;
  }
  const repo = process.env.GITHUB_REPOSITORY;
  const { workflow_runs: runs } = await api(
    `/repos/${repo}/actions/workflows/${workflow}/runs?branch=main&status=completed&per_page=${RUNS}`,
  );
  let sha;
  for (const run of runs) {
    const { jobs } = await api(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`);
    const found = deployedIn(jobs, jobName);
    if (found) {
      sha = found;
      console.log(`builder-in-service: the builder in service was deployed by run ${run.id}, from ${sha}`);
      break;
    }
  }
  if (!sha) {
    console.log(`builder-in-service: no deploy of the builder in the last ${runs.length} runs of ${workflow}`);
    return 2;
  }
  execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', sha], { stdio: 'ignore' });
  const changed = execFileSync('git', ['diff', '--name-only', sha, 'HEAD', '--', ...INTERFACE], { encoding: 'utf8' }).trim();
  if (changed) {
    console.log(`builder-in-service: changed since ${sha.slice(0, 9)}, so the builder in service may not fit this commit:\n${changed}`);
    return 1;
  }
  console.log(`builder-in-service: nothing between the builder and the control plane changed since ${sha.slice(0, 9)}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.log(`builder-in-service: ${err.message}`);
      process.exit(2);
    },
  );
}
