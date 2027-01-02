/**
 * D-84 (docs/rfc/plugin-inside-the-host.md): Notes installed, used and removed inside Todo, in local workerd
 * (`test/workerd-plugin-inside/`). The worker is `tools/plugin-inside-worker.ts`'s.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';
import { todoWithNotesInside } from './tools/plugin-inside-worker.js';

const config = await todoWithNotesInside('plugin-inside', () => ({
  assets: undefined,
  vars: { PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret' },
}));

export default defineConfig({
  // Nothing outside answers: the issuer Todo is configured with does not exist.
  plugins: [cloudflareTest({ wrangler: { configPath: config }, miniflare: { outboundService: () => new Response(null, { status: 502 }) } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-plugin-inside/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
