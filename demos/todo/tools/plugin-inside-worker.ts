/**
 * Todo's worker with Notes inside it, for local workerd (D-84): what `vitest.plugin-inside.config.ts` tests and
 * `tools/plugin-inside-dev.mts` starts.
 *
 * Todo is its checked-in generated entry, and the script is the one the uploader makes of it (`asUploaded`): the
 * class a plugin's scopes run in, its binding, the Worker Loader and Notes itself are added by the platform's own
 * code. Notes is the module and the facts its release carries, made by the step `substrat push` makes them with.
 * Built output: run the build first.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declaredPluginInside, pluginInsideModules } from '@substrat-run/cli/dist/plugin-inside.js';
import { deriveDeclaredSurface, resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { asUploaded } from '../../../tools/workerd-as-uploaded.mjs';

const todo = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Write the worker and its wrangler config, and answer the config's path. `over` adds to the config (`vars`, `assets`). */
export async function todoWithNotesInside(name: string, over: (derived: Record<string, unknown>) => { vars: Record<string, string>; [key: string]: unknown }): Promise<string> {
  const notes = join(todo, '../notes');
  const pkg = JSON.parse(readFileSync(join(notes, 'package.json'), 'utf8')) as { version: string; substrat: { slug: string } };
  const [facet, facts] = (
    await pluginInsideModules(notes, declaredPluginInside(notes)!, {
      slug: pkg.substrat.slug,
      version: pkg.version,
      model: JSON.parse(readFileSync(join(notes, 'model.json'), 'utf8')),
      registry: (await deriveDeclaredSurface(notes)).registry,
    })
  ).map((m) => m.content) as [Uint8Array, Uint8Array];
  const plugin = {
    name: 'notes@0',
    facts: JSON.parse(new TextDecoder().decode(facts)),
    digest: createHash('sha256').update(facet).digest('hex'),
    text: facet,
  };

  const { build: _build, ...derived } = resolveWranglerConfig(todo).cfg as Record<string, unknown>;
  const uploaded = await asUploaded(todo, derived, { out: name, pluginScope: { app: 'todo', plugin } });
  const { vars, ...rest } = over(derived);
  const config = join(todo, 'node_modules/.cache/workerd-test', `${name}.json`);
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(
    config,
    JSON.stringify({
      ...uploaded,
      compatibility_date: '2026-07-01',
      compatibility_flags: [...new Set([...uploaded.compatibility_flags, 'nodejs_compat'])],
      ...rest,
      vars: { ...uploaded.vars, ...vars },
    }),
  );
  return config;
}
