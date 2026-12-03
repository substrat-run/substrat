/**
 * Track B (#3466): the facet a supervised entry loads, packaged from the vertical's own packages.
 *
 * A generated entry that declares `substrat.entry.scopes: "supervised"` exports the platform's
 * supervisor as its scope class. The supervisor loads the vertical's scope code through the Worker
 * Loader, from the text the upload carries as `SCOPE_FACET` (`scopeFacetCodeFrom` in
 * `@substrat-run/adapter-cloudflare`), with an empty env and no network. That text is this module's
 * product: the facet module `renderScopeFacet` derives from the provision module, bundled into ONE
 * ES module, because the loader is handed that one module and resolves nothing beyond it.
 *
 * ## From the versions the vertical pins
 *
 * Both halves come from the vertical, never from this CLI:
 * - the module is rendered by the vertical's own `@substrat-run/model-emit` (`pinnedModelEmit`, the
 *   same import `substrat entry` renders the entry with), and
 * - the bundle resolves `@substrat-run/adapter-cloudflare`, the kernel and every module the
 *   provision module imports from the vertical's directory, as `substrat push`'s wrangler build
 *   resolves the entry.
 * So the facet runs the kernel the entry beside it was built against. The bundle leaves only what
 * the runtime supplies as imports: `cloudflare:*` and node's builtins (the facet runs with
 * `nodejs_compat`). Anything else either resolves from the vertical or refuses the build here.
 *
 * ## Not wired into a release
 *
 * Nothing that ships calls this yet; `substrat serve` does, for a local run (`localConfigFor`).
 * `substrat push`, `substrat preview create` and the platform
 * build refuse a supervised entry (#3825), because the uploader binds neither `SCOPE_FACET` nor
 * `SCOPE_LOADER`. This is the packaging that refusal is replaced by once it does
 * (`docs/architecture/scope-facets.md` §7). Todo's supervised workerd suite loads its facet from
 * this function's output, so the bundle that suite holds to fresh scopes and no network is the one
 * a push would carry.
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { CannotRun } from './changeset.js';
import { pinnedModelEmit } from './entry.js';

/**
 * Render and bundle the scope facet of the vertical at `dir`: its `substrat.permissions` provision
 * module's scope class, as `renderScopeFacet` writes it. Returns the bundle's text, what the upload
 * would carry as `SCOPE_FACET`. Throws `CannotRun`, naming the remedy, for anything the author fixes.
 */
export async function bundleScopeFacet(dirArg: string): Promise<string> {
  const dir = resolve(dirArg);
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) throw new CannotRun(`no package.json under ${dir}`);
  const s =
    (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { name?: string; slug?: string; permissions?: string } }).substrat ?? {};
  const provision = s.permissions;
  if (!provision) throw new CannotRun('the scope facet is built from substrat.permissions, the provision module, and package.json declares none');
  if (!/\.ts$/.test(provision) || provision.startsWith('/') || provision.includes('..') || !existsSync(join(dir, provision))) {
    throw new CannotRun(`substrat.permissions names ${provision}; name a .ts file inside the vertical`);
  }

  const { emit, version } = await pinnedModelEmit(dir);
  if (typeof emit.renderScopeFacet !== 'function') {
    throw new CannotRun(
      `@substrat-run/model-emit${version ? ` ${version}` : ''} has no renderScopeFacet.\n` +
        '  Remedy: upgrade it to a release that serves scopes through the supervisor.',
    );
  }
  let source: string;
  try {
    source = emit.renderScopeFacet({
      name: s.name ?? s.slug ?? 'vertical',
      provision: `./${provision.split('\\').join('/').replace(/\.ts$/, '.js')}`,
    });
  } catch (e) {
    throw new CannotRun(`renderScopeFacet refused substrat.permissions (${provision}): ${e instanceof Error ? e.message : String(e)}`);
  }

  try {
    const result = await build({
      // Written beside the vertical's package.json, so every import resolves where the vertical
      // resolves it: its own adapter-cloudflare and kernel, and its own modules.
      stdin: { contents: source, resolveDir: dir, sourcefile: 'substrat-scope-facet.ts', loader: 'ts' },
      absWorkingDir: dir,
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*', ...builtinModules],
      write: false,
      logLevel: 'silent',
    });
    return result.outputFiles[0]!.text;
  } catch (e) {
    const first = (e as { errors?: { text?: string }[] }).errors?.[0]?.text ?? (e instanceof Error ? e.message : String(e));
    throw new CannotRun(
      `the scope facet does not bundle from ${dir}: ${first}\n` +
        '  Remedy: depend on @substrat-run/adapter-cloudflare at a release that exports defineScopeFacet, ' +
        'and keep the provision module bundleable for a worker.',
    );
  }
}
