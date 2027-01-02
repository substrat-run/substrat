/**
 * A vertical's workerd suite config, as the platform UPLOADS the vertical (#1902) rather than
 * as its source declares it.
 *
 * Since #1902 a vertical that declares schedules and exports no sweeper is given one at
 * upload: the control plane's `withPlatformEntry` adds the platform's entry module, the
 * sweeper module it re-exports from, the `SWEEPER` binding and the class's migration — and,
 * since A5 (#3471, #3695), the delivery broker's forwarding class and its binding when the bundle
 * registers a broker (`platformBrokerDecision`). A suite
 * that ran `src/worker.ts` as its main module would run a worker with no timer at all, which
 * is not what production runs. So this takes the producers themselves — the CLI's
 * `deriveDeclaredSurface` and `sweeperClassesOf` (what the push declares), control-plane-api's
 * `platformSweeperDecision` (what the push route decides from it) and `withPlatformEntry`
 * (what the uploader then does) — applies them to the derived
 * wrangler config, writes the platform's modules beside it, and points `main` at the
 * platform's entry. Built output, like every other caller of those packages from a config:
 * run `pnpm build` first.
 *
 *   const cfg = await asUploaded(here, derived);
 *
 * The modules go to `<dir>/.workerd-uploaded/` (gitignored), not under `node_modules`: the
 * workers pool does not transform an import made from a module in there, so the entry's
 * import of the vertical's TypeScript would never resolve.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { deriveDeclaredSurface, sweeperClassesOf } from '../packages/cli/dist/push.js';
import { platformBrokerDecision, platformSweeperDecision, withPlatformEntry } from '../packages/control-plane-api/dist/platform-entry.js';
import { holdsPlugins } from '../packages/control-plane-api/dist/plugin-in-upload.js';
import { storeDriverReleaseDigest } from '../packages/contracts/dist/store-release-digest.js';
import { withStoreEntry, withSupervisedStoreEntry } from '../packages/control-plane-api/dist/store-entry.js';
import { bundledEntry } from './bundled-entry.mjs';

/**
 * What a push of `dir` declares about its sweeper (#1902): the schedules its modules declare
 * (`deriveDeclaredSurface`, which bundles and imports the permission entry) and the sweeper
 * classes its entry exports — memoized per directory, since that build is the slow part.
 *
 * @param {string} dir  the vertical's directory
 * @param {Record<string, any>} cfg  its deploy config
 */
export function declaredSweeper(dir, cfg) {
  let found = memo.get(dir);
  if (!found) {
    found = deriveDeclaredSurface(dir).then(({ schedules }) => ({ schedules, sweeperClasses: sweeperClassesOf(dir, cfg) }));
    memo.set(dir, found);
  }
  return found;
}
const memo = new Map();

// `bundledEntry` lives in its own module so a suite that needs only the bundle (scope-facets)
// does not load the CLI's and the control plane's built output.
export { bundledEntry };

/**
 * @param {string} dir  the vertical's directory
 * @param {Record<string, any>} derived  its wrangler config, as `resolveWranglerConfig` derived it
 * @param {{ out?: string, pluginScope?: import('../packages/control-plane-api/dist/deploy.js').VerticalBundle['pluginScope'] }} [options]
 *   `out` names a directory of its own under `.workerd-uploaded`; `pluginScope` is the plugin the app holds (D-84)
 * @returns {Promise<Record<string, any>>} the config to hand the workers pool
 */
export async function asUploaded(dir, derived, { out = '', pluginScope } = {}) {
  const cacheDir = join(dir, '.workerd-uploaded', out);
  mkdirSync(cacheDir, { recursive: true });
  const main = resolve(dir, String(derived.main));
  const { schedules, sweeperClasses } = await declaredSweeper(dir, derived);
  const doBindings = derived.durable_objects?.bindings ?? [];
  const migrations = derived.migrations ?? [];
  // The vertical's entry, named by its path from where the platform's modules are written —
  // the uploader names it by its path from the script root, and the entry imports it so.
  const entry = relative(cacheDir, main).split('\\').join('/');
  const nodeCompat = (derived.compatibility_flags ?? []).includes('nodejs_compat');
  const modules = [{ name: entry, content: await bundledEntry(main, { nodeCompat }), contentType: 'application/javascript+module' }];
  const bindings = doBindings.map((b) => ({ type: 'durable_object_namespace', name: b.name, class_name: b.class_name }));
  // The decision the control plane makes once, at push, from the same declaration.
  const decision = platformSweeperDecision({ schedules, bindings, ...(sweeperClasses ? { sweeperClasses } : {}) }, { entry, modules });
  if ('refuse' in decision) throw new Error(`the control plane would refuse this push: ${decision.refuse}`);
  // A5: the broker as the push route decides it, from the same minified bytes.
  const broker = platformBrokerDecision({ bindings }, { entry, modules });
  if (pluginScope && !holdsPlugins({ entry, modules })) throw new Error('the control plane would upload this release without its plugin: its kernel registers no plugin scope class');
  const uploaded = withPlatformEntry({
    entry,
    modules,
    doClasses: migrations.flatMap((m) => m.new_sqlite_classes ?? []),
    bindings,
    supplySweeper: decision.supply,
    supplyBroker: broker.supply,
    ...(pluginScope ? { pluginScope } : {}),
    // #2245: the uploader may add `nodejs_als`, which the entry's AsyncLocalStorage needs.
    compatibilityFlags: derived.compatibility_flags ?? [],
  });
  for (const m of uploaded.modules) {
    if (m.name !== entry) writeFileSync(join(cacheDir, m.name), m.content);
  }
  const added = uploaded.bindings.slice(doBindings.length);
  const declared = new Set(migrations.flatMap((m) => m.new_sqlite_classes ?? []));
  const newClasses = uploaded.doClasses.filter((c) => !declared.has(c));
  return {
    ...derived,
    main: join(cacheDir, uploaded.entry),
    ...(added.some((b) => b.type === 'worker_loader') ? { worker_loaders: added.filter((b) => b.type === 'worker_loader').map((b) => ({ binding: b.name })) } : {}),
    compatibility_flags: uploaded.compatibilityFlags,
    durable_objects: {
      bindings: [
        ...doBindings,
        ...added.filter((b) => b.type === 'durable_object_namespace').map((b) => ({ name: b.name, class_name: b.class_name })),
      ],
    },
    migrations: newClasses.length
      ? [...migrations, { tag: `platform-${migrations.length + 1}`, new_sqlite_classes: newClasses }]
      : migrations,
    vars: {
      ...(derived.vars ?? {}),
      ...Object.fromEntries(added.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text])),
    },
  };
}

/**
 * A store script as the platform uploads it (#2289): the entry in front of the driver,
 * the object class migrated, and the script name and public keys bound. The driver's source
 * is bundled the way a push bundles an entry. The caller starts workerd from `main` and
 * `modules`.
 *
 * @param {string} dir
 * @param {{ driverMain: string, className: string, script: string, callerPublicKeys: string[], platformPublicKeys: string[] }} options
 */
export async function storeScriptAsUploaded(dir, options) {
  const cacheDir = join(dir, '.workerd-uploaded', 'store');
  mkdirSync(cacheDir, { recursive: true });
  const driverMain = resolve(dir, options.driverMain);
  const uploaded = withStoreEntry(
    {
      entry: 'driver.js',
      modules: [{ name: 'driver.js', content: await bundledEntry(driverMain), contentType: 'application/javascript+module' }],
      doClasses: [],
      bindings: [],
    },
    {
      className: options.className,
      script: options.script,
      callerPublicKeys: options.callerPublicKeys,
      platformPublicKeys: options.platformPublicKeys,
    },
  );
  for (const module of uploaded.modules) writeFileSync(join(cacheDir, module.name), module.content);
  const text = Object.fromEntries(
    uploaded.bindings.filter((binding) => binding.type === 'plain_text').map((binding) => [binding.name, binding.text]),
  );
  return {
    main: join(cacheDir, uploaded.entry),
    modules: uploaded.modules.map((module) => join(cacheDir, module.name)),
    className: 'SubstratStoreObject',
    binding: 'SUBSTRAT_STORE',
    compatibilityFlags: uploaded.compatibilityFlags,
    text,
  };
}

/**
 * D-70 (#4596): the store script as the supervised upload builds it, for a JavaScript test driver: the
 * supervised entry, the driver-code module, and the bundled driver as an inert Data module. Answers each
 * module with its type, the release sha256 the script is pinned to, and the plain-text bindings, with
 * that pin among them as every store upload binds it.
 */
export async function supervisedStoreScriptAsUploaded(options) {
  const driver = { name: 'driver.js', content: await bundledEntry(options.driverMain) };
  const release = { language: 'js', entry: driver.name, modules: [driver], compatibilityDate: options.compatibilityDate };
  const sha256 = await storeDriverReleaseDigest(release);
  const built = withSupervisedStoreEntry(release, {
    className: options.className,
    script: options.script,
    callerPublicKeys: options.callerPublicKeys,
    platformPublicKeys: options.platformPublicKeys,
  });
  const text = Object.fromEntries(
    built.bindings.filter((binding) => binding.type === 'plain_text').map((binding) => [binding.name, binding.text]),
  );
  return {
    sha256,
    modules: built.modules.map((module) => ({
      type: module.contentType === 'application/javascript+module' ? 'ESModule' : 'Data',
      path: module.name,
      contents: module.content,
    })),
    compatibilityDate: built.compatibilityDate,
    compatibilityFlags: built.compatibilityFlags,
    loader: built.bindings.find((binding) => binding.type === 'worker_loader').name,
    text: { ...text, SUBSTRAT_STORE_RELEASE: sha256 },
  };
}
