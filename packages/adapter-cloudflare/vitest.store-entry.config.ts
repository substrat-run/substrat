/**
 * K-64's store call through a GENERATED entry, run in workerd as the platform uploads it (#3378) —
 * `store-entry/`, and nothing else. The same entry declares the MCP chain's master half (#4532), so
 * `store-entry/mcp-apps.test.ts` runs that wiring as uploaded too.
 *
 * The fixture vertical (`store-entry/fixture`) declares one mint operation, a store's keys and a
 * routes module whose routes call `door.storeCall`. Its entry is not checked in: this config renders
 * it with the current `renderEntry` when the suite starts, so the suite runs what the generator
 * writes today, and no generated file needs a gate of its own. It goes into the fixture's
 * `.workerd-uploaded/` (gitignored), not under `node_modules`, because the workers pool does not
 * transform an import made from a module in there, and the platform's entry imports this one as
 * TypeScript. Then `tools/workerd-as-uploaded.mjs` fronts it with the platform's entry, which is
 * what installs the store-call sink the request's invocation line is written from.
 *
 * Built output (the CLI, control-plane-api and model-emit `dist`), like every caller of those
 * packages from a config: run `pnpm build` first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { renderEntry } from '@substrat-run/model-emit';
import { asUploaded } from '../../tools/workerd-as-uploaded.mjs';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'store-entry', 'fixture');

// The generated entry imports `@substrat-run/adapter-cloudflare`, and from inside this package no
// `node_modules` links it. A package under the fixture re-exporting this one's built root lets both
// builds resolve it (the bundle `asUploaded` reads with esbuild, and the pool's own). A re-export
// rather than a symlink to this directory, which would put the package inside itself; gitignored,
// as `node_modules` is. The entry imports the root only.
const self = join(fixture, 'node_modules', '@substrat-run', 'adapter-cloudflare');
mkdirSync(self, { recursive: true });
writeFileSync(join(self, 'package.json'), JSON.stringify({ name: '@substrat-run/adapter-cloudflare', type: 'module', main: 'index.js' }));
writeFileSync(join(self, 'index.js'), "export * from '../../../../../dist/index.js';\n");

// The entry, as `substrat entry` renders it from the fixture's declaration.
const out = join(fixture, '.workerd-uploaded', 'worker.generated.ts');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  renderEntry({
    name: 'fixture-store-call-vertical',
    sources: ['spec/model.ts', 'perms.ts', 'routes.ts', 'mcp-apps.ts'],
    provision: '../perms.js',
    envSpec: false,
    operations: [{ from: '../spec/model.js', names: ['fixtureOperations'] }],
    ownerRole: 'owner',
    routes: '../routes.js',
    // It declares a scope store and routes, so a route's store call follows the platform's switch
    // (K-67), which this suite leaves unset: every call here is the app's.
    storeCalls: true,
    // The person's other apps at /api/mcp, over the fixture's register (#4532).
    mcpApps: '../mcp-apps.js',
  }),
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(fixture).cfg;
const uploaded = await asUploaded(fixture, derived);
const config = join(here, 'node_modules/.cache/store-entry/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...uploaded,
    name: 'fixture-store-call-vertical',
    // The two shared secrets the platform and the router present. Test values.
    vars: { ...uploaded.vars, PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret' },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['store-entry/**/*.test.ts'],
    // One file at a time, as the old pool's `singleWorker` ran them.
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
