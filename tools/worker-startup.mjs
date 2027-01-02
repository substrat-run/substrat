#!/usr/bin/env node
/**
 * The startup of the largest workers, held to a budget.
 *
 * Cloudflare refuses a Worker whose startup (evaluating the bundle's module scope) takes too much
 * CPU: "Script startup exceeded CPU time limit", validation 10021. Nothing before a deploy runs a
 * bundle that way, so the dashboard and the meridian demo grew toward the limit unseen, and the
 * release that crossed it (0.262) was the first anything said: both uploads were refused. The
 * control plane's TEST deploy was refused the same way a few commits later.
 *
 * CPU time is the limit, but not something a CI run can measure steadily. What drives it is: the
 * module scope builds every schema the worker declares, and the garbage collector's share of
 * startup grows with what that allocates (it was close to half of the refused bundles' profiles).
 * So this reads the heap a bundle's module scope leaves allocated, which is steady across runs
 * and machines (35.6 MB locally, 35.7 MB in CI), and refuses one over its budget.
 *
 * Each bundle is the one `wrangler deploy` uploads (`--dry-run --outdir`, the committed config; the
 * ids `tools/wrangler-config.mjs` fills in do not change the code). The control plane deploys
 * minified (#4442); the dashboard and the router do not, so they are measured unminified, and their
 * numbers are not comparable with the one `substrat push` reports for a vertical, which it minifies
 * (#4929). It is imported in a fresh Node process, each
 * `cloudflare:*` import answered by a stub (`packages/cli/src/startup-heap.ts`, which a platform
 * build measures a pushed app with too).
 *
 * Measured, module-scope heap (and `wrangler check startup`, workerd, local, busy CPU):
 *   dashboard  0.261 (deployed) 83 MB, 0.262 (refused) 84 MB (300-390 ms) -> zod 4.6, one zod: 36 MB (135-160 ms)
 *   meridian   0.261 77 MB, 0.262 (refused) 77 MB (190-200 ms)          -> zod 4.6: 47 MB (100-106 ms)
 *   control plane, TEST deploy refused after 0.262: 96 MB, two zods (210 ms) -> zod 4.6, one zod: 44 MB (95-118 ms)
 *   router     12 MB -> 8 MB
 *   Tock on the platform's host (0.288 host build, minified) 21.5 MB, its script 5.0 MB
 *   control plane, 39.5 MB and 16,400 schemas -> 32.5 MB and 9,700 once contracts' build made each schema
 *              expression it repeats one instance (packages/contracts/scripts/share-schemas.mjs, #4442)
 *              -> 26.5 MB once its config stopped keeping function names (`keep_names`)
 * The budgets sit between: the bundles that met the limit fail by a wide margin, the fixed ones have room.
 *
 *   pnpm lint:worker-startup
 *   node tools/worker-startup.mjs --bundle path/to/worker.js    judge one bundle already built
 *
 * The heap above leaves out the script's own text on some Node versions (24 does; 22 does not), and
 * workerd keeps that text for as long as the isolate lives. So it is judged on its own, for a worker
 * that names a `scriptBudgetMB`: one byte a character, or two for every character once the script
 * holds a single one above U+00FF. Measured in workerd, the control plane's heap after its first
 * request was 36.2 MB unminified and 26.8 MB minified, and 21.4 MB once the script was also free of
 * such characters (#4442). Minifying drops the comments and esbuild escapes the string literals;
 * a regular expression literal is kept as written, so write `\\uXXXX` in one.
 *
 * Needs the build: the bundles read the workspace packages' `dist`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { measureStartupHeapMB } from '../packages/cli/dist/startup-heap.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The workers judged, each with what its module scope may leave on the heap, in MB: the platform
 * workers that build the most schemas. (A pushed vertical is measured when it is built for a push,
 * with the same `startup-heap.ts`; the meridian demo that stood here is removed.) `assets` is the
 * directory the config names, relative to `dir` (null for a worker with none).
 */
export const WORKERS = [
  { dir: 'apps/dashboard', assets: 'web/dist', budgetMB: 60 },
  // Held near what it is (26.5 MB of heap, 6.3 MB of script), not at the limit
  // it would be refused at: the rise since #5020 was about 0.6 MB per 100 merges and no single merge,
  // so only a budget a few MB above the value shows it. Raising either takes a line saying what the growth bought.
  { dir: 'apps/control-plane', assets: '../console/dist', budgetMB: 29, scriptBudgetMB: 6.7, countSchemas: true },
  // Small, and on every request's path: a budget well under the others, so the router taking
  // in the schemas the control plane builds shows here rather than in its next deploy.
  { dir: 'apps/router', assets: null, budgetMB: 30 },
  // A release on the platform's own host (RFC §6.4): the published host, minified, beside the app's data,
  // as `substrat push` ships it. The host builds the app at module scope, so this is Tock's startup too.
  // 21.5 MB, its script 5.0 MB, when the row was added.
  { dir: 'demos/tock', platformHost: true, budgetMB: 40, scriptBudgetMB: 8 },
];
const RUNS = 3;
const SCHEMA_CHILD = join(ROOT, 'tools', 'worker-startup-schemas-child.mjs');

/**
 * The bundle `wrangler deploy` would upload for the worker in `dir`, written under `out`; for a release on
 * the platform's host, the host and its data module, as the CLI ships them (`platformHostRelease`).
 */
async function bundleOf({ dir, assets, platformHost }, out) {
  const at = join(ROOT, dir);
  if (platformHost) {
    const { platformHostRelease } = await import('../packages/cli/dist/platform-host.js');
    const { modules } = await platformHostRelease(at);
    for (const m of modules) writeFileSync(join(out, m.name), m.content);
    return join(out, modules.find((m) => m.type === 'application/javascript+module').name);
  }
  // The assets are uploaded beside the worker, never into it, but wrangler refuses a config
  // whose assets directory does not exist. An empty one bundles the same worker.
  if (assets) mkdirSync(join(at, assets), { recursive: true });
  const wrangler = join(at, 'node_modules', '.bin', 'wrangler');
  execFileSync(wrangler, ['deploy', '-c', 'wrangler.jsonc', '--dry-run', '--outdir', out], { cwd: at, stdio: ['ignore', 'pipe', 'inherit'] });
  const js = readdirSync(out).filter((f) => f.endsWith('.js'));
  if (js.length !== 1) throw new Error(`${dir}: expected one bundle in ${out}, found ${js.join(', ') || 'none'}`);
  return join(out, js[0]);
}

/** The median of `RUNS` measurements, each in its own process so none inherits another's heap. */
export async function startupHeapMB(bundle) {
  const runs = [];
  // Longer than a push waits: a gate on a busy runner must answer, and nobody is waiting on it.
  for (let i = 0; i < RUNS; i++) runs.push(await measureStartupHeapMB(bundle, { timeoutMs: 60_000 }));
  return runs.sort((a, b) => a - b)[Math.floor(runs.length / 2)];
}

/** What V8 holds of a script's text, and the first character that doubles it, with where it is. */
export function scriptText(source) {
  const wide = /[^\u0000-\u00ff]/.exec(source);
  return {
    mb: (source.length * (wide ? 2 : 1)) / 2 ** 20,
    wide: wide && `U+${wide[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} in ${JSON.stringify(source.slice(Math.max(0, wide.index - 60), wide.index + 20))}`,
  };
}

const SCRIPT_ADVICE =
  'The script is kept minified (`"minify": true` in its wrangler config) and free of characters above\n' +
  'U+00FF, either of which about doubles it. Write such a character in a regular expression as\n' +
  '`\\uXXXX`, or find what made the bundle grow. Raising a budget needs a line beside it in `WORKERS`\n' +
  'saying what the growth bought.';

const ADVICE =
  'Cloudflare refuses a Worker whose startup takes too much CPU (validation 10021), and what the\n' +
  'module scope allocates is most of what it does. Build what is large on first use instead of at\n' +
  'import (a memoized function, a schema behind a getter), or find what added a second copy of a\n' +
  'library (`grep "^// .*node_modules" <bundle>.js` lists the bundled modules). Raising a budget needs a\n' +
  'line beside it in `WORKERS` saying what the growth bought.';

async function main() {
  const argv = process.argv.slice(2);
  const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

  const one = at('--bundle');
  if (one) {
    if (!existsSync(one)) {
      console.error(`worker-startup: no bundle at ${one}`);
      process.exitCode = 1;
      return;
    }
    console.log(`worker-startup: ${one}: module scope leaves ${(await startupHeapMB(one)).toFixed(1)} MB on the heap`);
    return;
  }

  const over = [];
  const scriptsOver = [];
  for (const worker of WORKERS) {
    const scratch = mkdtempSync(join(tmpdir(), 'worker-startup-'));
    try {
      const bundle = await bundleOf(worker, scratch);
      const mb = await startupHeapMB(bundle);
      const script = scriptText(readFileSync(bundle, 'utf8'));
      const budget = worker.scriptBudgetMB;
      const held = `${worker.dir}: the script's text takes ${script.mb.toFixed(1)} MB${budget ? ` (budget ${budget} MB)` : ''}`;
      console.log(`worker-startup: ${held}`);
      if (budget && script.mb > budget) scriptsOver.push(script.wide ? `${held}\n    ${script.wide}` : held);
      const said = `${worker.dir}: module scope leaves ${mb.toFixed(1)} MB on the heap (budget ${worker.budgetMB} MB)`;
      console.log(`worker-startup: ${said}`);
      if (mb > worker.budgetMB) over.push(said);
      // Printed, never judged: the schemas the module scope leaves alive, which is most of that heap.
      if (worker.countSchemas) {
        const count = await measureStartupHeapMB(bundle, { childPath: SCHEMA_CHILD, timeoutMs: 120_000 }).catch(() => null);
        console.log(`worker-startup: ${worker.dir}: ${count === null ? 'zod schemas not counted' : `${count} zod schemas alive after startup (not a budget)`}`);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  if (over.length) {
    console.error(`\nworker-startup: over budget:\n  ${over.join('\n  ')}\n\n${ADVICE}`);
    process.exitCode = 1;
  }
  if (scriptsOver.length) {
    console.error(`\nworker-startup: script over budget:\n  ${scriptsOver.join('\n  ')}\n\n${SCRIPT_ADVICE}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
