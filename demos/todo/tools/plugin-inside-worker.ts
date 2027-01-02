/**
 * Todo's worker with Notes inside it, for local workerd (D-84): what `vitest.plugin-inside.config.ts` tests and
 * `tools/plugin-inside-dev.mts` starts.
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
import { declaredPluginInside, pluginInsideModules } from '@substrat-run/cli/dist/plugin-inside.js';
import { deriveDeclaredSurface, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { PLUGIN_SCOPE_BINDING } from '@substrat-run/contracts';

const todo = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Write the worker and its wrangler config, and answer the config's path. `over` adds to the config (`vars`, `assets`). */
export async function todoWithNotesInside(name: string, over: (derived: Record<string, unknown>) => Record<string, unknown>): Promise<string> {
  const notes = join(todo, '../notes');
  const out = join(todo, '.workerd-uploaded', name);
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

  const { build: _build, ...derived } = resolveWranglerConfig(todo).cfg as Record<string, unknown>;
  const config = join(todo, 'node_modules/.cache/workerd-test', `${name}.json`);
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
      ...over(derived),
    }),
  );
  return config;
}
