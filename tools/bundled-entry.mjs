/**
 * An entry bundled the way `substrat push`'s wrangler build bundles it, for a workerd suite that
 * needs the bytes a push would upload. Re-exported by `workerd-as-uploaded.mjs`; its own module so a
 * caller that needs only the bundle loads no other package's built output.
 */
import { builtinModules } from 'node:module';
import { build } from 'esbuild';

/**
 * The vertical's entry, bundled and minified the way `substrat push`'s wrangler build does
 * (esbuild, workerd conditions, `cloudflare:*` left as imports). The push route reads one fact
 * from these bytes — whether the bundle registers the scope host the supplied sweeper runs
 * (#1646) — so the decision is made over a real build rather than an empty stand-in, and a
 * registration a minifier dropped would refuse here first. Memoized per entry.
 *
 * A worker with `nodejs_compat` (`nodeCompat`) reaches node's builtins by their bare names too
 * (`crypto`), and wrangler's build leaves those as imports for the runtime, as it does `node:*`.
 *
 * @param {string} main  the entry's absolute path
 * @param {{ nodeCompat?: boolean }} [options]
 * @returns {Promise<Uint8Array>}
 */
export function bundledEntry(main, options = {}) {
  const key = `${main}${options.nodeCompat ? '#node' : ''}`;
  let found = bundles.get(key);
  if (!found) {
    found = build({
      entryPoints: [main],
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*', ...(options.nodeCompat ? builtinModules : [])],
      write: false,
      logLevel: 'silent',
    }).then((r) => r.outputFiles[0].contents);
    bundles.set(key, found);
  }
  return found;
}
const bundles = new Map();
