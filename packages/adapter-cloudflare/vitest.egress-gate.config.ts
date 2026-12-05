/**
 * Track D (#3476): the egress gate's entry, in workerd — `egress-gate/`, and nothing else.
 *
 * The fixture script (`egress-gate/fixture/worker.ts`) exports the gate and loads a facet through the
 * Worker Loader with its `globalOutbound` pointed at it. Its own config, beside the facet suites', so
 * no two suites share a wrangler file. Built output (contracts `dist`): run its build first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const config = join(here, 'node_modules/.cache/egress-gate/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    name: 'egress-gate-fixture',
    main: join(here, 'egress-gate', 'fixture', 'worker.ts'),
    // The Worker Loader, at the date the Track B spikes ran on; ctx.exports is on by default there.
    compatibility_date: '2026-07-01',
    worker_loaders: [{ binding: 'LOADER' }],
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['egress-gate/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
