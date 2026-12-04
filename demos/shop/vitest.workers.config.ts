/**
 * The DEPLOYED worker, run in workerd (#3378) — `test/workerd/`, and nothing else.
 *
 * Every other suite here drives the module on the node host, which has no door: who a signed-in
 * stranger becomes is the generated entry's to decide (`src/worker.generated.ts`), so the open
 * sign-up is held here, against the entry `substrat push` uploads.
 *
 * The config is the one `substrat push` builds from: `resolveWranglerConfig` derives it from
 * `substrat.runtimeNeeds` exactly as the push does. Two things are left out, both on purpose:
 * `build` (the SPA — nothing here requests a static file) and `assets` (the push reads those
 * itself and never hands them to wrangler).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;

const config = join(here, 'node_modules/.cache/workerd-test/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: resolve(here, String(derived.main)),
    // The two shared secrets the platform and the router present, and the version the deploy
    // injects (#1242). Test values; a real deploy injects its own.
    vars: {
      PLATFORM_SECRET: 'test-platform-secret',
      ROUTER_SECRET: 'test-router-secret',
      SUBSTRAT_VERSION_ID: '01JTESTVRSN0000000000000S0',
    },
  }),
);

export default defineConfig({
  // The suite provisions one storefront in `beforeAll` and signs people up into it.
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
