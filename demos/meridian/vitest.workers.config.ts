/**
 * The DEPLOYED worker, run in workerd (#1646) — `test/workerd/`, and nothing else.
 *
 * Every other suite here drives the module on the node host, where `server.ts` runs the
 * platform sweep on a timer — so none of them could see that the hosted worker ran no
 * schedules at all. This one runs the deployed entry, `src/worker.generated.ts`.
 *
 * The config is the one `substrat push` builds from: `resolveWranglerConfig` reads
 * `wrangler.jsonc` exactly as the push does, so a store dropped there is a binding missing
 * here too. Two things are left out, both on purpose: `build` (the SPA — nothing here
 * requests a static file) and `assets` (the push reads those itself and never hands them
 * to wrangler).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { ATTACHMENT_BLOB_BINDING, blobStoreBindingName } from '@substrat-run/contracts';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/**
 * The entitlements a dashboard install projects into a new scope: what package.json
 * declares, else the bare slug (apps/dashboard `installEntitlements`). The suite's
 * standard-install case provisions with exactly these, so the scope enforces them the way
 * a real install does (#304, #443).
 */
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; entitlements?: string[] };
};
const installEntitlements = pkg.substrat.entitlements?.length ? pkg.substrat.entitlements : [pkg.substrat.slug];

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;

/**
 * Two installed tenants' attachment buckets, bound the way the control plane binds them on a
 * pushed script (#1995): one `r2_bucket` per tenant under `blobStoreBindingName`, side by side
 * on the one worker. The worker is handed no resolver — the host reads these itself.
 */
const ATTACHMENT_TENANTS = ['01JTESTATTACHTENANT000000A', '01JTESTATTACHTENANT000000B'];
const config = join(here, 'node_modules/.cache/workerd-test/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: resolve(here, String(derived.main)),
    r2_buckets: ATTACHMENT_TENANTS.map((t) => ({
      binding: blobStoreBindingName(ATTACHMENT_BLOB_BINDING, t),
      bucket_name: `attachments-${t.toLowerCase()}`,
    })),
    // The two shared secrets the platform and the router present, and the version the
    // deploy injects (#1242). Test values; a real deploy injects its own.
    vars: {
      PLATFORM_SECRET: 'test-platform-secret',
      ROUTER_SECRET: 'test-router-secret',
      SUBSTRAT_VERSION_ID: '01JTESTVRSN0000000000000M0',
      // Read by the suite only — the worker never looks at it.
      TEST_INSTALL_ENTITLEMENTS: JSON.stringify(installEntitlements),
      TEST_ATTACHMENT_TENANTS: JSON.stringify(ATTACHMENT_TENANTS),
    },
  }),
);

export default defineConfig({
  // The suite walks one deployment through provision → due work → sweep → delete,
  // so storage must carry across `it` blocks.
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
