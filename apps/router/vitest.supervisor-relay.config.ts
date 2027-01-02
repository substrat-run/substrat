/**
 * The supervisor's relay transport, run in workerd (#3491) — `supervisor-relay/`, and nothing else.
 *
 * Two workers, as the platform would run them. `router` is the router's own entry, bundled the way a
 * deploy bundles it, so the entrypoint under test is `SupervisorRelayCalls` as it ships. The suite's
 * worker stands in for a pushed script: a Durable Object whose ALARM calls the router through the
 * service binding the uploader would add, with the props it would write. Its outbound fetches go to
 * `egress`, which records them, so the suite can say the relay never needed one.
 *
 * Built output (the router's workspace dependencies), like every caller of those packages from a
 * config: run `pnpm build` first.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { SUPERVISOR_RELAY_BINDING, SUPERVISOR_RELAY_ENTRYPOINT } from '@substrat-run/contracts';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';
import { TEST_ROUTER_KEY } from './test/wire-key.js';

const router = async () =>
  (
    await build({
      entryPoints: [fileURLToPath(new URL('./src/index.ts', import.meta.url).href)],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*'],
      write: false,
    })
  ).outputFiles[0]!.text;

/** Every outbound fetch the stand-in script made, read by the suite through `EGRESS_SEEN`. */
const egress: string[] = [];

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      miniflare: {
        serviceBindings: {
          // What the uploader would add: the router's entrypoint, the calling app in its props.
          [SUPERVISOR_RELAY_BINDING]: { name: 'router', entrypoint: SUPERVISOR_RELAY_ENTRYPOINT, props: { app: 'shop', calls: [] } },
          // The same entrypoint with no props: a binding the uploader did not write.
          UNWRITTEN_RELAY: { name: 'router', entrypoint: SUPERVISOR_RELAY_ENTRYPOINT },
          EGRESS_SEEN: () => Response.json(egress),
        },
        outboundService: (request: Request) => {
          egress.push(request.url);
          return new Response('no egress in this suite', { status: 599 });
        },
        workers: [
          {
            name: 'router',
            modules: [{ type: 'ESModule', path: 'router.mjs', contents: await router() }],
            compatibilityDate: '2025-01-01',
            bindings: { WIRE_ROUTER_KEY: TEST_ROUTER_KEY },
          },
        ],
      },
      wrangler: { configPath: './supervisor-relay/wrangler.jsonc' },
    }),
  ],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['supervisor-relay/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
}));
