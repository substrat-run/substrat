#!/usr/bin/env node
/**
 * `turbo run <task> …` for the root scripts, with what those scripts carried before Turborepo.
 *
 *   node tools/turbo-run.mjs build                 # every member but the scratch projects
 *   node tools/turbo-run.mjs typecheck --filter=@substrat-run/kernel...
 *
 * 1. The builder studio's scratch projects (`.builder/projects/*`) are workspace members and
 *    gitignored, and the sweeps leave them out (#769, pnpm-workspace.yaml). Turborepo refuses
 *    a filter naming a directory that does not exist, which is every CI checkout and most
 *    local ones, so the exclusion is added only when the directory is there.
 * 2. The remote cache. CI sets TURBO_* itself. Anywhere else, `scripts/turbo-cache.mjs setup`
 *    (or `local`) writes the read-only client settings to a file in the user's config
 *    directory, read here for every key the environment does not already set. So every
 *    checkout and worktree on the machine reads the shared cache with no per-checkout step,
 *    and cannot write to it: the settings in that file are read-only, at the worker and in
 *    TURBO_CACHE (`remote:r`).
 *
 * Arguments after the task pass through to `turbo run` unchanged.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where `scripts/turbo-cache.mjs` writes the client settings for this machine. */
export function clientEnvFile(env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.config');
  return join(base, 'substrat', 'turbo.env');
}

/** `KEY=value` lines; `#` comments and blank lines skipped. No quoting, no expansion. */
export function parseEnvFile(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith('#')) out[m[1]] = m[2];
  }
  return out;
}

/** The `--filter`s that leave the scratch projects out, for the directories that exist. */
export function scratchExclusions(root = ROOT) {
  const projects = join(root, '.builder', 'projects');
  if (!existsSync(projects)) return [];
  const members = readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory());
  return members.length ? ['--filter=!./.builder/projects/*', '--filter=!./.builder/projects/*/app'] : [];
}

/** Exclusions alone select everything but them; beside a positive filter they narrow it. */
export function turboArgs(task, rest, root = ROOT) {
  return ['run', task, ...scratchExclusions(root), ...rest];
}

function main() {
  const [task, ...rest] = process.argv.slice(2);
  if (!task) {
    console.error('usage: node tools/turbo-run.mjs <task> [turbo run args…]');
    process.exit(2);
  }
  const env = { ...process.env };
  const file = clientEnvFile(env);
  if (!env.CI && existsSync(file)) {
    for (const [k, v] of Object.entries(parseEnvFile(readFileSync(file, 'utf8')))) env[k] ??= v;
  }
  env.TURBO_TELEMETRY_DISABLED ??= '1';
  // The workspace's own turbo, also when this file is run directly rather than by pnpm.
  env.PATH = [join(ROOT, 'node_modules', '.bin'), env.PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
  const res = spawnSync('turbo', turboArgs(task, rest), {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.error) {
    console.error(`turbo-run: ${res.error.message} (is \`turbo\` installed? run \`pnpm install\`)`);
    process.exit(1);
  }
  process.exit(res.status ?? 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
