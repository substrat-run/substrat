/**
 * Which workers this repo has, and the config each one is built from — the one list the
 * bundle-level worker lints (`worker-node-imports`, `worker-entry-exports`) walk, so a worker
 * one of them sees cannot be missing from the other.
 *
 * Every tracked `wrangler.jsonc` with a `main`, each second worker a package deploys from a config
 * of its own (`SECOND_WORKERS`), every vertical whose package.json declares
 * `substrat.runtimeNeeds` (its config derived the way `substrat push` derives it), and the
 * scaffold template, materialized into `packages/template-check` first. Needs the CLI's `dist`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A worker deployed from a package's second config, beside its `wrangler.jsonc` (#2614: the outside connectors' relay). */
const SECOND_WORKERS = ['apps/vertical-egress/wrangler.outside-connector.jsonc'];

/** Directories holding a worker: tracked wrangler configs, and verticals declaring runtime needs. */
function workerDirs() {
  const tracked = execFileSync('git', ['ls-files', '*wrangler.jsonc', '*package.json'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((p) => p && !p.startsWith('spikes/') && !p.includes('node_modules/'));
  return [...new Set(tracked.map((p) => dirname(p)))].sort();
}


/**
 * @returns {Promise<{ workers: { name: string, dir: string, cfg: Record<string, any> }[], unreadable: string[] }>}
 *   `unreadable` names each directory whose config could not be read, for the caller to refuse.
 */
export async function workerEntries() {
  // Loaded here, not at the top, so a unit test of a rule that imports this needs no build.
  const { experimental_readRawConfig } = await import('wrangler');
  const { readRuntimeNeeds, wranglerConfigFor } = await import('../packages/cli/dist/push.js');
  const { templates } = await import('./template-sync.mjs');

  /**
   * The config a deploy of `dir` builds with: `substrat.runtimeNeeds` wins, derived the way
   * `substrat push` derives it; otherwise the hand-authored `wrangler.jsonc`, read by wrangler.
   */
  const deployConfigOf = (abs) => {
    const needs = readRuntimeNeeds(abs);
    if (needs) return wranglerConfigFor(needs);
    const path = join(abs, 'wrangler.jsonc');
    return existsSync(path) ? experimental_readRawConfig({ config: path }).rawConfig : undefined;
  };

  const workers = [];
  const unreadable = [];
  for (const dir of workerDirs()) {
    const abs = join(ROOT, dir);
    let cfg;
    try {
      cfg = deployConfigOf(abs);
    } catch (e) {
      unreadable.push(`${dir}: its deploy config could not be read: ${String(e?.message ?? e).split('\n')[0]}`);
      continue;
    }
    if (!cfg || typeof cfg.main !== 'string') continue;
    // A test pool's harness worker: the pool runs it under its own flags, and nothing deploys it.
    if (cfg.main.startsWith('test/')) continue;
    // Not a workspace member (an `examples/*` fixture installs from npm): nothing to resolve.
    if (!existsSync(join(abs, 'node_modules'))) continue;
    workers.push({ name: dir, dir: abs, cfg });
  }
  for (const config of SECOND_WORKERS) {
    const abs = join(ROOT, dirname(config));
    try {
      workers.push({ name: config, dir: abs, cfg: experimental_readRawConfig({ config: join(ROOT, config) }).rawConfig });
    } catch (e) {
      unreadable.push(`${config}: its deploy config could not be read: ${String(e?.message ?? e).split('\n')[0]}`);
    }
  }
  // The scaffold's runtime needs, as `create-substrat` writes them into its package.json
  // (`packageJson` in project-files.js): the entry it declares, and no node flag.
  const { packageJson } = await import('../packages/create-substrat/project-files.js');
  for (const t of templates()) {
    workers.push({
      name: t.id === 'sample' ? 'the scaffold template (packages/template-check)' : `the ${t.id} scaffold template (packages/template-check/${t.id})`,
      dir: t.dir,
      cfg: { main: JSON.parse(packageJson('template', t.kind)).substrat.runtimeNeeds.entry, compatibility_flags: [] },
    });
  }
  return { workers, unreadable };
}
