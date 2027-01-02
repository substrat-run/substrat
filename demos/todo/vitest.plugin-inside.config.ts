/**
 * D-84 (docs/rfc/plugin-inside-the-host.md): Notes installed, used and removed inside Todo, in local workerd
 * (`test/workerd-plugin-inside/`).
 *
 * Todo is its checked-in generated entry, unchanged: the platform's routes, the door and Todo's own plugin routes
 * are the ones it deploys. What the uploader is to add is added here: the class a plugin's scopes run in, its
 * binding, the Worker Loader, and the plugins the script carries. Notes is the module and the facts its release
 * carries, made by the step `substrat push` makes them with. Built output: run the build first.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { declaredPluginInside, pluginInsideModules } from '@substrat-run/cli/dist/plugin-inside.js';
import { deriveDeclaredSurface, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { PLUGIN_SCOPE_BINDING } from '@substrat-run/contracts';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const notes = join(here, '../notes');
const out = join(here, '.workerd-uploaded', 'plugin-inside');
mkdirSync(out, { recursive: true });

const pkg = JSON.parse(readFileSync(join(notes, 'package.json'), 'utf8')) as { version: string; substrat: { slug: string } };
const [facet, facts] = (
  await pluginInsideModules(notes, declaredPluginInside(notes)!, {
    slug: pkg.substrat.slug,
    version: pkg.version,
    model: JSON.parse(readFileSync(join(notes, 'model.json'), 'utf8')),
    registry: (await deriveDeclaredSurface(notes)).registry,
  })
).map((m) => new TextDecoder().decode(m.content)) as [string, string];
writeFileSync(
  join(out, 'plugins.json'),
  JSON.stringify({ 'notes@0': { ...JSON.parse(facts), digest: createHash('sha256').update(facet).digest('hex'), text: facet } }),
);
writeFileSync(
  join(out, 'test-worker.ts'),
  `// Todo's own entry, and what the uploader adds to a script that holds plugins. Never part of an upload.
import { definePluginScopeDO } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_PLUGINS_KEY } from '@substrat-run/contracts';
import todo from '../../src/worker.generated.js';
import PLUGINS from './plugins.json';
export * from '../../src/worker.generated.js';
export const PluginScopeDO = definePluginScopeDO({ app: 'todo' });
globalThis[Symbol.for(PLATFORM_PLUGINS_KEY)] = PLUGINS;
export default todo;
`,
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(here).cfg;
const config = join(here, 'node_modules/.cache/workerd-test/plugin-inside.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: join(out, 'test-worker.ts'),
    durable_objects: {
      bindings: [...(derived.durable_objects as { bindings: object[] }).bindings, { name: PLUGIN_SCOPE_BINDING, class_name: 'PluginScopeDO' }],
    },
    migrations: [...(derived.migrations as object[]), { tag: 'plugin-scope', new_sqlite_classes: ['PluginScopeDO'] }],
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: { PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret' },
  }),
);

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
