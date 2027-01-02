/**
 * A routed request's body, in workerd — `request-body/`, and nothing else.
 *
 * Its own suite because what it holds exists only in workerd: an incoming request's body is neutered
 * once its response is sent, and a read after that fails on the trace of the worker that owns the
 * request, not in any promise a test can await. A node suite has no such body; the router's
 * `test/worker.test.ts` hands it plain `Request`s.
 *
 * Four workers. `router` is the router's own entry, bundled the way a deploy bundles it. `directory`
 * stands in for the control plane's route read, `vertical` for the app a hostname routes to (it reads
 * a body only on `/read`, and answers everything else 404 without reading, as an app does a path it
 * does not serve), and `tail` is the router's tail worker, which keeps every trace the router ends so
 * the suite reads what Workers Logs would: the outcome and the exceptions.
 *
 * Built output (the router's workspace dependencies), like every caller of those packages from a
 * config: run `pnpm build` first.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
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

/** One hostname, routed to the `shop` vertical's static binding (`VERTICAL_SHOP`). */
const directory = `
import { DurableObject } from 'cloudflare:workers';
export class Directory extends DurableObject {
  readRoute(hostname) {
    if (hostname !== 'acme.example.com') return undefined;
    return {
      tenant_id: '01JZ0000000000000000000001',
      scope_id: '01JZ0000000000000000000002',
      vertical_slug: 'shop',
      surface: 'app',
      region: null,
      status: 'active',
    };
  }
}
export default { fetch: () => new Response(null, { status: 404 }) };
`;

/** Reads the body on \`/read\` and answers its length and the \`Content-Length\` it was sent; otherwise 404, unread. */
const vertical = `
export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== '/read') return new Response('not here', { status: 404 });
    const body = await request.arrayBuffer();
    return new Response(body.byteLength + ' ' + request.headers.get('content-length'));
  },
};
`;

/** Keeps every router trace (its URL, outcome and exceptions) and answers them all on a fetch. */
const tail = `
const seen = [];
export default {
  tail(events) {
    for (const e of events) seen.push({ url: e.event?.request?.url ?? null, outcome: e.outcome, exceptions: e.exceptions.map((x) => x.name + ': ' + x.message) });
  },
  fetch: () => Response.json(seen),
};
`;

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2025-01-01',
        serviceBindings: { ROUTER: 'router', ROUTER_TRACES: 'tail' },
        workers: [
          {
            name: 'router',
            modules: [{ type: 'ESModule', path: 'router.mjs', contents: await router() }],
            compatibilityDate: '2025-01-01',
            bindings: { WIRE_ROUTER_KEY: TEST_ROUTER_KEY },
            durableObjects: { CONTROL_PLANE: { className: 'Directory', scriptName: 'directory' } },
            serviceBindings: { VERTICAL_SHOP: 'vertical' },
            tails: ['tail'],
          },
          {
            name: 'directory',
            modules: [{ type: 'ESModule', path: 'directory.mjs', contents: directory }],
            compatibilityDate: '2025-01-01',
            durableObjects: { DIRECTORY: 'Directory' },
          },
          { name: 'vertical', modules: [{ type: 'ESModule', path: 'vertical.mjs', contents: vertical }], compatibilityDate: '2025-01-01' },
          { name: 'tail', modules: [{ type: 'ESModule', path: 'tail.mjs', contents: tail }], compatibilityDate: '2025-01-01' },
        ],
      },
    }),
  ],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['request-body/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
}));
