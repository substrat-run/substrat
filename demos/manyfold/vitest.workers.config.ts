/**
 * The DEPLOYED worker, run in workerd (#1653) — `test/workerd/`, and nothing else.
 *
 * Every other suite here drives the module on the node host, and none of them runs the
 * worker entry (`src/worker.generated.ts`), which is where Manyfold's provision hook lives,
 * and what the platform re-runs on every install of this LISTED vertical at every promote since #1653.
 *
 * The config is the one `substrat push` builds from: `resolveWranglerConfig` derives it
 * from `substrat.runtimeNeeds` exactly as the push does, so a store dropped there is a
 * binding missing here too. What the upload adds for the supervisor class is added here as well: its loader
 * and the packaged facet, so a fresh install runs in a facet as it does deployed. Two things are left out, both on purpose: `build` (the SPA —
 * nothing here requests a static file) and `assets` (the push uploads those itself, and the
 * runtime serves them without invoking the worker).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/**
 * The entitlements a dashboard install projects into a new scope: what package.json
 * declares, else the bare slug (apps/dashboard `installEntitlements`).
 */
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; entitlements?: string[] };
};
const installEntitlements = pkg.substrat.entitlements?.length ? pkg.substrat.entitlements : [pkg.substrat.slug];

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;
const config = join(here, 'node_modules/.cache/workerd-test/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: resolve(here, String(derived.main)),
    // Facets and the Worker Loader, at the date the supervised suite runs.
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    // The two shared secrets the platform and the router present, and the version the
    // deploy injects (#1242). Test values; a real deploy injects its own.
    vars: {
      PLATFORM_SECRET: 'test-platform-secret',
      ROUTER_SECRET: 'test-router-secret',
      // The binding-default identity (AUTH_PROVIDER defaults to 'oidc'): what an install with no
      // delivered `substrat:auth` runs on, and what a delivery overrides (#2201).
      OIDC_ISSUER: 'https://binding-issuer.test',
      SUBSTRAT_VERSION_ID: '01JTESTVRSN0000000000000F0',
      SCOPE_FACET: await bundleScopeFacet(here),
      // Read by the suite only — the worker never looks at it.
      TEST_INSTALL_ENTITLEMENTS: JSON.stringify(installEntitlements),
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd/**/*.test.ts'],
    // One file at a time, as the old pool's `singleWorker` ran them.
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
