#!/usr/bin/env node
/**
 * A worker's entry module exports only functions and classes, besides its default handler (#3495).
 *
 * Local workerd reads every export of the entry (`main`) as an entrypoint, and refuses one that
 * is neither a function nor a handler: `export const WINDOW_MS = 2_000` stops `wrangler dev` with
 * `Incorrect type for map entry 'WINDOW_MS'`. A deploy accepts the same bundle and a suite
 * imports the module rather than run it as an entry, so nothing else reddens. workerd would let
 * an exported array or object through as one more handler; that is refused here too, since a
 * value in the entry is never meant as one, and the next one may be a number.
 *
 * So this bundles each worker, imports the bundle inside workerd (the one `wrangler dev` runs)
 * from a wrapper module that is the entry in its place, and reads `typeof` each export there:
 * real values, whatever spelling declared them (`export *`, a re-export, a computed constant).
 * A bundle that cannot be built or loaded is refused, never skipped.
 *
 * The fix is to declare the value in another module and import it into the entry
 * (`apps/control-plane/src/constants.ts`).
 *
 * The workers are `tools/worker-entries.mjs`'s: every tracked `wrangler.jsonc` with a `main`,
 * every vertical declaring `substrat.runtimeNeeds`, and the scaffold template.
 *
 *   pnpm lint:worker-entry-exports
 *   pnpm test:worker-entry-exports     the rule, on fixtures
 *
 * Needs the build: the bundles read the workspace packages' `dist`.
 */
import { execSync } from 'node:child_process';
import { builtinModules, createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { workerEntries } from './worker-entries.mjs';

// The Miniflare `wrangler dev` itself runs, resolved through wrangler so the two cannot differ.
const fromWrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { Miniflare } = fromWrangler('miniflare');

/** For a config that states none (the scaffold's runtime needs). */
const DEFAULT_COMPATIBILITY_DATE = '2025-01-01';

const PROBE = `import * as entry from './entry.mjs';
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
export default { fetch: () => Response.json(Object.keys(entry).map((name) => [name, kindOf(entry[name])])) };
`;

/** The entry as one ES module, plus the `.wasm` files it imports. */
async function bundle(entry) {
  const wasm = new Map();
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['module', 'main'],
    // Builtins stay imports, as wrangler leaves them: workerd answers the ones the flags give,
    // and a `require` behind a guard that never runs (tweetnacl's) does not fail the bundle.
    external: ['cloudflare:*', 'node:*', ...builtinModules],
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'worker-modules',
        setup(b) {
          b.onResolve({ filter: /\.wasm$/ }, (args) => {
            const name = `${wasm.size}-${basename(args.path)}`;
            wasm.set(name, resolve(args.resolveDir, args.path));
            return { path: `./${name}`, external: true };
          });
        },
      },
    ],
  });
  return { code: result.outputFiles[0].text, wasm };
}

/**
 * Each export of `entry` with what it is inside workerd.
 *
 * @param {string} entry  the entry module's absolute path
 * @param {{ flags?: string[], date?: string }} [options]  the worker's compatibility settings
 * @returns {Promise<[string, string][]>}
 */
export async function entryExports(entry, { flags = [], date = DEFAULT_COMPATIBILITY_DATE } = {}) {
  const { code, wasm } = await bundle(entry);
  const modules = {
    'probe.mjs': { type: 'esm', contents: PROBE },
    'entry.mjs': { type: 'esm', contents: code },
  };
  for (const [name, path] of wasm) modules[name] = { type: 'wasm', contents: new Uint8Array(readFileSync(path)) };
  const said = [];
  const mf = new Miniflare({
    workers: [{ config: { name: 'entry-exports', compatibilityDate: date, compatibilityFlags: flags, manifest: { mainModule: 'probe.mjs', modules } } }],
    // Without this workerd's log goes to this process; its lines say why a start failed.
    handleStructuredLogs: (log) => said.push(log),
  });
  try {
    const res = await mf.dispatchFetch('http://entry/');
    return await res.json();
  } catch (e) {
    // Miniflare's own message says only that the runtime failed; workerd's stderr says why.
    const why = said.find((log) => log.level === 'error')?.message;
    throw new Error(why ?? String(e?.message ?? e), { cause: e });
  } finally {
    await mf.dispose().catch(() => {});
  }
}

/** The exports workerd should not be handed: every non-function, but for a default handler object. */
export function offendingExports(exports) {
  return exports.filter(([name, kind]) => kind !== 'function' && !(name === 'default' && kind === 'object'));
}

/**
 * `entryExports` for one worker. Its `build.command` is what `wrangler dev` runs first, and an
 * entry may import a file that command generates; it can also build a whole web app, so it runs
 * only for an entry that does not load without it.
 */
async function exportsOf({ dir, cfg }, entry) {
  const load = () => entryExports(entry, { flags: cfg.compatibility_flags ?? [], date: cfg.compatibility_date });
  try {
    return await load();
  } catch (e) {
    if (!cfg.build?.command) throw e;
    execSync(cfg.build.command, { cwd: resolve(dir, cfg.build.cwd ?? '.'), stdio: 'pipe' });
    return load();
  }
}

async function main() {
  const { workers, unreadable } = await workerEntries();
  const offences = [...unreadable];
  const checked = [];
  for (const w of workers) {
    const entry = join(w.dir, w.cfg.main);
    const shown = relative(process.cwd(), entry);
    if (!existsSync(entry)) {
      offences.push(`${w.name}: its entry ${shown} does not exist`);
      continue;
    }
    let exports;
    try {
      exports = await exportsOf(w, entry);
    } catch (e) {
      offences.push(`${w.name}: could not load ${shown} in workerd: ${String(e?.message ?? e).split('\n').slice(0, 3).join(' ')}`);
      continue;
    }
    checked.push(w.name);
    const bad = offendingExports(exports);
    if (bad.length) offences.push(`${w.name}: ${shown} exports ${bad.map(([name, kind]) => `${name} (${kind})`).join(', ')}`);
  }

  if (offences.length) {
    console.error(
      `worker-entry-exports: ${offences.length} worker entry problem(s):\n\n  ${offences.join('\n  ')}\n\n` +
        'Local workerd reads every export of an entry as an entrypoint, so `wrangler dev` stops on a plain value.\n' +
        'Declare it in another module and import it into the entry.',
    );
    process.exit(1);
  }
  console.log(`worker-entry-exports: ${checked.length} worker entries export only functions and classes:\n  ${checked.join('\n  ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
