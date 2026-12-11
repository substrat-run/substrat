#!/usr/bin/env node
/**
 * The dashboard's startup, held to a budget.
 *
 * Cloudflare refuses a Worker whose startup (evaluating the bundle's module scope) takes too much
 * CPU: "Script startup exceeded CPU time limit", validation 10021. Nothing before the deploy runs
 * the bundle that way, so the dashboard grew toward the limit unseen and the release that crossed
 * it was the first anything said: the upload was refused, and the deploy after it never ran.
 *
 * CPU time is the limit, but not something a CI run can measure steadily. What drives it is: the
 * module scope builds every schema the worker declares, and the garbage collector's share of
 * startup grows with what that allocates (it was close to half of the refused bundle's profile).
 * So this reads the heap the bundle's module scope leaves allocated, which is steady across runs
 * and machines, and refuses one over `BUDGET_MB`.
 *
 * The bundle is the one `wrangler deploy` uploads (`--dry-run --outdir`, the committed config; the
 * ids `tools/wrangler-config.mjs` fills in do not change the code). It is imported in a fresh Node
 * process, each `cloudflare:*` import answered by a stub (`tools/dashboard-startup.hooks.mjs`).
 *
 * Measured: release 0.261 (deployed, at the edge) 83 MB, release 0.262 (refused) 84 MB, the same
 * code on zod 4.6 with one zod in the bundle 36 MB. `wrangler check startup` profiled the refused
 * bundle at 300-390 ms of CPU locally, and the fixed one at 135-160 ms. The budget sits between
 * them: the bundles that met the limit fail it by a wide margin, and the fixed one has room.
 *
 *   pnpm lint:dashboard-startup
 *   node tools/dashboard-startup.mjs --bundle path/to/worker.js    judge a bundle already built
 *
 * Needs the build: the bundle reads the workspace packages' `dist`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** What the dashboard's module scope may leave on the heap, in MB. */
export const BUDGET_MB = 60;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const APP = join(ROOT, 'apps', 'dashboard');
const RUNS = 3;

/** In the child: import the bundle and print the heap its module scope left allocated, in MB. */
async function measure(bundle) {
  register('./dashboard-startup.hooks.mjs', import.meta.url);
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  await import(pathToFileURL(bundle).href);
  globalThis.gc();
  const after = process.memoryUsage().heapUsed;
  console.log(JSON.stringify({ heapMB: (after - before) / 1048576 }));
}

/** The bundle `wrangler deploy` would upload, written under `out`. */
function bundleDashboard(out) {
  // The assets are uploaded beside the worker, never into it, but wrangler refuses a config
  // whose assets directory does not exist. An empty one bundles the same worker.
  mkdirSync(join(APP, 'web', 'dist'), { recursive: true });
  const wrangler = join(APP, 'node_modules', '.bin', 'wrangler');
  execFileSync(wrangler, ['deploy', '-c', 'wrangler.jsonc', '--dry-run', '--outdir', out], { cwd: APP, stdio: ['ignore', 'pipe', 'inherit'] });
  return join(out, 'worker.js');
}

/** The median of `RUNS` measurements, each in its own process so none inherits another's heap. */
export function startupHeapMB(bundle) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const out = execFileSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--measure', bundle], { stdio: ['ignore', 'pipe', 'inherit'] });
    runs.push(JSON.parse(out.toString().trim().split('\n').pop()).heapMB);
  }
  return runs.sort((a, b) => a - b)[Math.floor(runs.length / 2)];
}

async function main() {
  const argv = process.argv.slice(2);
  const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  if (argv.includes('--measure')) return measure(at('--measure'));

  let bundle = at('--bundle');
  let scratch;
  if (!bundle) {
    scratch = mkdtempSync(join(tmpdir(), 'dashboard-startup-'));
    bundle = bundleDashboard(scratch);
  }
  if (!existsSync(bundle)) {
    console.error(`dashboard-startup: no bundle at ${bundle}`);
    process.exit(1);
  }
  try {
    const mb = startupHeapMB(bundle);
    const said = `the dashboard's module scope leaves ${mb.toFixed(1)} MB on the heap (budget ${BUDGET_MB} MB)`;
    if (mb > BUDGET_MB) {
      console.error(
        `dashboard-startup: ${said}.\n\n` +
          'Cloudflare refuses a Worker whose startup takes too much CPU (validation 10021), and what the\n' +
          'module scope allocates is most of what it does. Build what is large on first use instead of at\n' +
          'import (a memoized function, a schema behind a getter), or find what added a second copy of a\n' +
          'library (`grep "^// .*node_modules" worker.js` lists the bundled modules).',
      );
      process.exitCode = 1;
    } else {
      console.log(`dashboard-startup: ${said}.`);
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
