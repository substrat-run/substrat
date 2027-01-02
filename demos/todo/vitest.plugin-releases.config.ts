/**
 * #3535 (D-84): a plugin's scope inside a host whose platform packages come from two releases, in
 * local workerd (`test/workerd-plugin-releases/`).
 *
 * Everywhere else the scope host, the supervisor and the facet come from one build. A plugin inside a
 * host breaks that: the supervisor is the platform's, the scope host is as old as the host app's release,
 * and the facet is as old as the plugin's. So this suite takes each of the three from this checkout or
 * from `FLOOR`, a published release, and runs Notes' module, as a facet, under every pair it is asked for.
 *
 * `FLOOR` is the oldest release whose facet answers every call the suite makes: the paged export's held
 * method came with it, and a facet before it refuses that call. Raise it (to a published version) when the
 * supervisor or the scope host starts to need more of a facet, and say so in the PR: every plugin packaged
 * before the new floor has to be packaged, and admitted, again.
 *
 * The older release is installed FROM NPM into `node_modules/.cache/plugin-releases/` once, as
 * `tools/peer-floor.mjs` installs its floors, so no lockfile carries it. Only the adapter and the kernel are pinned
 * to it: contracts and the rest come by those packages' own ranges, as npm resolves them today. Its facet is Notes' source of today
 * over the older packages. Each side names the release it was built from, every event carries the two that wrote
 * it, and the tests read them there, so a suite that ran one release twice is red.
 * The last test runs the same two facets in Todo's own script, under the class a plugin's scopes run in. Built output of this checkout (model-emit, adapter-cloudflare, kernel): build first.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { renderScopeFacet } from '@substrat-run/model-emit';
import { defineConfig } from 'vitest/config';
import { bundledEntry } from '../../tools/bundled-entry.mjs';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const FLOOR = '0.298.0';

const here = dirname(fileURLToPath(import.meta.url));
const notes = join(here, '../notes');
const cache = join(here, 'node_modules/.cache/plugin-releases');
const out = join(here, '.workerd-uploaded', 'plugin-releases');
mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });

/** The older release, installed whole or not there: a directory of this name is a finished install. */
const installed = join(cache, FLOOR);
if (!existsSync(installed)) {
  const fresh = mkdtempSync(join(cache, 'installing-'));
  writeFileSync(
    join(fresh, 'package.json'),
    JSON.stringify({ private: true, type: 'module', dependencies: { '@substrat-run/adapter-cloudflare': FLOOR, '@substrat-run/kernel': FLOOR } }),
  );
  const install = () =>
    execFileSync('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: fresh, stdio: 'inherit' });
  try {
    try {
      install();
    } catch {
      install();
    }
  } catch (cause) {
    rmSync(fresh, { recursive: true, force: true });
    throw new Error(`NPM FAULT, not a test failure: npm could not install ${FLOOR} of the platform's packages, tried twice, so no test ran. Run it again when the registry answers.`, { cause });
  }
  renameSync(fresh, installed);
}

const SIDE = "export { CloudflareScopeHost, defineScopeSupervisorDO } from '@substrat-run/adapter-cloudflare';\n";
/** What only this checkout has: Todo itself, in one bundle with its host, and the class its plugins' scopes run in. */
const SIDE_NOW = `${SIDE}import { definePluginScopeDO, defineScopeDO } from '@substrat-run/adapter-cloudflare';
import { MODULES, permissions } from '../../../src/provision.js';
export { MODULES as TODO_MODULES, permissions as todoPermissions };
export const TodoScope = defineScopeDO(MODULES, {}, { permissions });
export const PluginScope = definePluginScopeDO({ app: 'todo' });
`;
const FACET = renderScopeFacet({ name: 'Notes', provision: './src/provision.js' });
/** The release each side was built from: read from the package it resolved, never from what it was asked for. */
const built: Record<string, string> = {};
/** One release's facet over Notes, and its scope host and supervisor, bundled from the packages `dir` resolves. */
async function release(name: 'now' | 'floor', dir: string): Promise<string> {
  const of = JSON.parse(readFileSync(findPackageJSON('@substrat-run/adapter-cloudflare', pathToFileURL(join(dir, 'side.ts')))!, 'utf8')).version as string;
  built[name] = of;
  for (const part of ['src', 'spec']) {
    rmSync(join(dir, part), { recursive: true, force: true });
    cpSync(join(notes, part), join(dir, part), { recursive: true });
  }
  writeFileSync(join(dir, 'facet.ts'), FACET);
  writeFileSync(join(dir, 'side.ts'), `${name === 'now' ? SIDE_NOW : SIDE}export const RELEASE = ${JSON.stringify(of)};\n`);
  writeFileSync(join(out, `side-${name}.js`), await bundledEntry(join(dir, 'side.ts'), { nodeCompat: true }));
  // The first line says which release the text is; the supervisor below reads it there.
  return `//${of}\n` + new TextDecoder().decode(await bundledEntry(join(dir, 'facet.ts'), { nodeCompat: true }));
}
const today = join(out, 'now');
mkdirSync(today, { recursive: true });
const facets = { now: await release('now', today), floor: await release('floor', installed) };
if (built.floor !== FLOOR || built.now === FLOOR) throw new Error(`vitest.plugin-releases.config.ts: the two sides are ${built.floor} and ${built.now}, not ${FLOOR} and another; nothing would be tested`);

const releases = join(out, 'releases.ts');
writeFileSync(
  releases,
  `// @ts-nocheck
import * as now from './side-now.js';
import * as floor from './side-floor.js';
export const sides = { now, floor };
export { MODULES, ROLES, permissions } from './now/src/provision.js';
export { NOTEPAD_CONTRACT } from './now/spec/model.js';
export { TODO_MODULES, todoPermissions, TodoScope, PluginScope } from './side-now.js';
/** The release whose facet an object loads, by the object's name: a test moves a scope by writing it. */
export const facetOf = new Map();
function supervisorOf(side) {
  return class extends side.defineScopeSupervisorDO({
    app: 'notes-in-todo',
    code: (env) => ({ compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'], mainModule: 'plugin.js', modules: { 'plugin.js': env.FACET_TEXT } }),
  }) {
    constructor(ctx, env) {
      const text = (t) => t['FACET_' + (facetOf.get(ctx.id.name) ?? 'now')];
      // Read at each call, as the isolate id is: another release restarts the facet over the same rows.
      super(ctx, new Proxy(env, { get: (t, k) => (k === 'FACET_TEXT' ? text(t) : k === 'SUBSTRAT_VERSION_ID' ? side.RELEASE + ' ' + text(t).split('\\n', 1)[0].slice(2) : t[k]) }));
    }
  };
}
export const SupervisorNow = supervisorOf(now);
export const SupervisorFloor = supervisorOf(floor);
export default { fetch: () => new Response(null, { status: 404 }) };
`,
);

const config = join(here, 'node_modules/.cache/workerd-test/plugin-releases.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    name: 'plugin-releases',
    main: releases,
    compatibility_date: '2026-07-01',
    compatibility_flags: ['nodejs_compat'],
    durable_objects: {
      bindings: [
        { name: 'SUPERVISOR_now', class_name: 'SupervisorNow' },
        { name: 'SUPERVISOR_floor', class_name: 'SupervisorFloor' },
        { name: 'TODO_SCOPE', class_name: 'TodoScope' },
        { name: 'PLUGIN_SCOPE', class_name: 'PluginScope' },
      ],
    },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['SupervisorNow', 'SupervisorFloor', 'TodoScope', 'PluginScope'] }],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: { FACET_now: facets.now, FACET_floor: facets.floor },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  resolve: { alias: { 'plugin-releases': releases } },
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-plugin-releases/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
