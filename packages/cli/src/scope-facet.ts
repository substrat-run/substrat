/**
 * Track B (#3466): the facet a supervised entry loads, packaged from the vertical's own packages.
 *
 * A generated entry that declares `substrat.entry.scopes: "supervised"` exports the platform's
 * supervisor as its scope class. The supervisor loads the vertical's scope code through the Worker
 * Loader, with an empty env and no network, from text: the `SCOPE_FACET` var a local run binds, or,
 * in a deployed script, the Text module `substrat push` writes into the release
 * (`PLATFORM_SCOPE_FACET_MODULE`), which the platform entry hands over (`scopeFacetCodeFrom` in
 * `@substrat-run/adapter-cloudflare`). That text is this module's product: the facet module
 * `renderScopeFacet` derives from the provision module, bundled into ONE ES module, because the
 * loader is handed that one module and resolves nothing beyond it.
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
 * ## Where it is called
 *
 * `substrat serve` packages it once per local run (`localConfigFor`). `buildRelease` packages it into
 * every release of a supervised entry, which ships only to a control plane that says it uploads the
 * facet with its loader (`assertPlaneShipsScopeFacets`, behind the plane's switch, off by default);
 * `--check` and a platform build not told so refuse it (`supervisedScopesRefusal`,
 * `docs/architecture/scope-facets.md` §7). Todo's supervised workerd suite loads its facet from this
 * function's output, as the uploader ships it, so the bundle that suite holds to fresh scopes and no
 * network is the one a push carries.
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { CannotRun } from './changeset.js';
import { pinnedModelEmit } from './entry.js';
import { RoutesFacetCallsRefused, routesFacetCallsRefusal } from './routes-facet-calls.js';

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
    throw new CannotRun(`substrat.permissions names ${provision}; name a .ts file inside the app`);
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

  return bundleFacet(dir, source, 'substrat-scope-facet.ts', (first) =>
    `the scope facet does not bundle from ${dir}: ${first}\n` +
    '  Remedy: depend on @substrat-run/adapter-cloudflare at a release that exports defineScopeFacet, ' +
    'and keep the provision module bundleable for a worker.',
  );
}

/** `source` bundled into one ES module, resolved from the vertical at `dir`: what the loader is handed. */
async function bundleFacet(
  dir: string,
  source: string,
  sourcefile: string,
  refusal: (first: string) => string,
  /** Told the app's own files that went into the bundle (not packages), as paths from `dir`. */
  ownFiles?: (files: string[]) => void,
): Promise<string> {
  try {
    const result = await build({
      // Written beside the vertical's package.json, so every import resolves where the vertical
      // resolves it: its own adapter-cloudflare and kernel, and its own modules.
      stdin: { contents: source, resolveDir: dir, sourcefile, loader: 'ts' },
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
      metafile: ownFiles !== undefined,
      logLevel: 'silent',
    });
    if (ownFiles !== undefined && result.metafile !== undefined) {
      const kept = new Set<string>();
      for (const out of Object.values(result.metafile.outputs)) {
        for (const [input, used] of Object.entries(out.inputs)) {
          if (used.bytesInOutput > 0 && !input.includes('node_modules/') && !input.startsWith('<') && !input.startsWith('..')) kept.add(input);
        }
      }
      ownFiles([...kept]);
    }
    return result.outputFiles[0]!.text;
  } catch (e) {
    const first = (e as { errors?: { text?: string }[] }).errors?.[0]?.text ?? (e instanceof Error ? e.message : String(e));
    throw new CannotRun(refusal(first));
  }
}

/** A module the declaration names, as the facet module at the vertical's root imports it. */
function ownModule(dir: string, field: string, file: unknown): string {
  if (typeof file !== 'string' || !/\.ts$/.test(file) || file.startsWith('/') || file.includes('..') || !existsSync(join(dir, file))) {
    throw new CannotRun(`substrat.entry.${field} names ${String(file)}; name a .ts file inside the app`);
  }
  return `./${file.split('\\').join('/').replace(/\.ts$/, '.js')}`;
}

/** How `bundleRoutesFacet` reads the declaration. */
export interface BundleRoutesFacetOptions {
  /**
   * The `substrat.entry.scopes` the entry is rendered with, where it is not the one package.json declares:
   * a suite that renders an opt-in the app does not declare. Absent, package.json's is read.
   */
  readonly scopes?: 'supervised' | 'new-supervised';
}

/**
 * Render and bundle the routes facet of the vertical at `dir` (25d, alternative A, scope-facets.md §9):
 * its `substrat.entry.routes` module mounted over the door handle, its `substrat.entry.door`
 * module's hooks, and, where every scope runs as a facet (`scopes: "supervised"`), its `substrat.entry.world`
 * module's `build`, which only that entry calls, as
 * `renderRoutesFacet` writes them. Returns the bundle's text: what a release
 * carries as the platform's `substrat-routes-facet.txt`, and a local run binds as `ROUTES_FACET`.
 *
 * The routes and door modules are bundled from the vertical, with the versions it pins, as the scope
 * facet is; the entry, which no longer imports the routes module, is not in it.
 */
export async function bundleRoutesFacet(dirArg: string, options: BundleRoutesFacetOptions = {}): Promise<string> {
  const dir = resolve(dirArg);
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) throw new CannotRun(`no package.json under ${dir}`);
  const s = (
    JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      substrat?: { name?: string; slug?: string; connectors?: unknown; entry?: { routes?: unknown; door?: unknown; world?: unknown; connectors?: unknown; scopes?: unknown } };
    }
  ).substrat ?? {};
  const routes = ownModule(dir, 'routes', s.entry?.routes);
  const door = s.entry?.door === undefined ? undefined : ownModule(dir, 'door', s.entry.door);
  // The world's build, packed only where the facet runs it: an entry that holds the world as data, which is
  // one whose every scope runs in its facet. `new-supervised` imports the world into the script and runs it there.
  const scopes = options.scopes ?? s.entry?.scopes;
  const world = s.entry?.world === undefined || scopes !== 'supervised' ? undefined : ownModule(dir, 'world', s.entry.world);
  // And the app's own connectors, for the same entry: its script runs none of their code (D-91).
  const connectors = s.entry?.connectors !== true || scopes !== 'supervised' ? undefined : ownModule(dir, 'connectors', s.connectors);

  const { emit, version } = await pinnedModelEmit(dir);
  if (typeof emit.renderRoutesFacet !== 'function') {
    throw new CannotRun(
      `@substrat-run/model-emit${version ? ` ${version}` : ''} has no renderRoutesFacet.\n` +
        "  Remedy: upgrade it to a release that runs an app's routes in their facet.",
    );
  }
  let source: string;
  try {
    source = emit.renderRoutesFacet({
      name: s.name ?? s.slug ?? 'vertical',
      routes,
      ...(door !== undefined ? { door } : {}),
      ...(world !== undefined ? { world } : {}),
      ...(connectors !== undefined ? { connectors } : {}),
    });
  } catch (e) {
    throw new CannotRun(`renderRoutesFacet refused substrat.entry: ${e instanceof Error ? e.message : String(e)}`);
  }
  let own: string[] = [];
  const bundle = await bundleFacet(
    dir,
    source,
    'substrat-routes-facet.ts',
    (first) =>
      `the routes facet does not bundle from ${dir}: ${first}\n` +
      '  Remedy: depend on @substrat-run/adapter-cloudflare and @substrat-run/vertical-host at releases that serve the routes facet, ' +
      'and keep the routes and door modules bundleable for a worker.',
    (files) => {
      own = files;
    },
  );
  // A call to the platform's relay fails at the first request in a facet, which has no network: refused here.
  const refusal = routesFacetCallsRefusal(
    bundle,
    own.flatMap((file) => {
      try {
        return [{ file, text: readFileSync(join(dir, file), 'utf8') }];
      } catch {
        return [];
      }
    }),
  );
  if (refusal !== null) throw new RoutesFacetCallsRefused(refusal);
  return bundle;
}

/**
 * The pre-flight of `substrat push`: bundle the routes facet here, before anything is uploaded, only to
 * refuse a call it cannot make. The platform builds the release from the source sent, so this costs the
 * person no upload for a refusal that build would give. Anything else this bundling meets (no packages
 * installed on this machine, say) is the platform's build to judge, and is not raised here.
 */
export async function assertRoutesFacetCalls(dirArg: string): Promise<void> {
  try {
    await bundleRoutesFacet(dirArg);
  } catch (e) {
    if (e instanceof RoutesFacetCallsRefused) throw e;
  }
}
