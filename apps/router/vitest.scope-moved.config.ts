/**
 * A moved scope's request, in workerd — `scope-moved/`, and nothing else.
 *
 * The router's own entry, bundled the way a deploy bundles it, in front of two scripts reached through a
 * stand-in dispatch namespace. The router's ordinary read answers script `old`; the directory's own read
 * answers where the scope is served. `old` answers every request 409 with `x-substrat-scope-moved` naming the scope, as a copy no
 * longer served does; `new` answers what it was sent. `test/scope-moved.test.ts` holds every case of the
 * router's half in node; this suite holds that the bundled router does it in workerd.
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

/** The router's entry, handed a dispatch namespace whose `get` names one of the two scripts. */
const entry = `
import router from './router.mjs';
export default {
  fetch(request, env, ctx) {
    const DISPATCH = { get: (name) => (name === 'old' ? env.SCRIPT_OLD : env.SCRIPT_NEW) };
    return router.fetch(request, { ...env, DISPATCH }, ctx);
  },
};
`;

const SCOPE = '01JZ0000000000000000000002';
/**
 * Two hostnames of one scope. The ordinary read answers script \`old\`, as a read model not yet caught up
 * does; the directory's own read (\`publish\`, the one a moved refusal asks) answers \`new\` for
 * \`moved.example.com\` and \`old\` still for \`stuck.example.com\`. Counts the directory's own reads.
 */
const directory = `
import { DurableObject } from 'cloudflare:workers';
export class Directory extends DurableObject {
  async readRoute(hostname, opts) {
    if (hostname !== 'moved.example.com' && hostname !== 'stuck.example.com') return undefined;
    if (opts?.publish) await this.ctx.storage.put('fresh', ((await this.ctx.storage.get('fresh')) ?? 0) + 1);
    return {
      tenant_id: '01JZ0000000000000000000001',
      scope_id: '${SCOPE}',
      vertical_slug: 'shop',
      surface: 'app',
      region: null,
      deployment_ref: opts?.publish && hostname === 'moved.example.com' ? 'new' : 'old',
    };
  }
  async fresh() { return (await this.ctx.storage.get('fresh')) ?? 0; }
}
export default {
  async fetch(request, env) {
    return Response.json({ fresh: await env.DIRECTORY.get(env.DIRECTORY.idFromName('control-plane')).fresh() });
  },
};
`;

const old = `
export default {
  fetch: () => new Response(JSON.stringify({ type: 'about:blank', status: 409, reason: 'scope_moved' }), {
    status: 409,
    headers: { 'content-type': 'application/problem+json', 'x-substrat-scope-moved': '${SCOPE}' },
  }),
};
`;
const fresh = `
export default {
  async fetch(request) {
    return Response.json({ served: 'new', method: request.method, body: request.body ? await request.text() : null });
  },
};
`;

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2025-01-01',
        serviceBindings: { ROUTER: 'router', DIRECTORY_ADMIN: 'directory' },
        workers: [
          {
            name: 'router',
            modules: [
              { type: 'ESModule', path: 'entry.mjs', contents: entry },
              { type: 'ESModule', path: 'router.mjs', contents: await router() },
            ],
            compatibilityDate: '2025-01-01',
            bindings: { WIRE_ROUTER_KEY: TEST_ROUTER_KEY },
            durableObjects: { CONTROL_PLANE: { className: 'Directory', scriptName: 'directory' } },
            serviceBindings: { SCRIPT_OLD: 'old', SCRIPT_NEW: 'new' },
          },
          {
            name: 'directory',
            modules: [{ type: 'ESModule', path: 'directory.mjs', contents: directory }],
            compatibilityDate: '2025-01-01',
            durableObjects: { DIRECTORY: 'Directory' },
          },
          { name: 'old', modules: [{ type: 'ESModule', path: 'old.mjs', contents: old }], compatibilityDate: '2025-01-01' },
          { name: 'new', modules: [{ type: 'ESModule', path: 'new.mjs', contents: fresh }], compatibilityDate: '2025-01-01' },
        ],
      },
    }),
  ],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['scope-moved/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
}));
