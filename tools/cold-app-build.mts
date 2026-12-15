/**
 * The platform build of every workspace vertical that declares a build, run from a cold tree.
 *
 *   pnpm lint:cold-app-build [--dry-run] [<package name or directory> …]
 *
 * A hosted `substrat push` builds in a fresh container: the source as committed, installed, no
 * `dist` anywhere. The builder then builds the vertical's workspace dependencies
 * (`dependencyBuildArgs` in apps/builder/src/workspace-build.ts, imported here so the two cannot
 * part) and runs the declared `substrat.runtimeNeeds.build` in the vertical's directory, as
 * wrangler does: through a shell, with each `node_modules/.bin` from there up on PATH.
 *
 * Nothing else in CI sees that state. The checks job builds the whole workspace first, so an app
 * whose declared build reads a package's `dist` that the builder never builds passes every suite
 * and fails only when pushed: demos/todo's app, whose `wa-*` JSX types come from
 * `@substrat-run/elements`' dist, did exactly that.
 *
 * Each vertical is judged cold on its own: before the next one, every ignored path the run
 * created is removed again, so one vertical's dependency build cannot warm another's. The tree
 * must be cold when it starts — a fresh checkout after `pnpm install --frozen-lockfile`, which is
 * what CI's `cold-app-build` job is. A tree holding a built `dist` is refused, rather than judged
 * warm: run it in a fresh worktree locally. It removes only what it built.
 */
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { dependencyBuildArgs } from '../apps/builder/src/workspace-build.ts';

const root = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const only = argv.filter((a) => !a.startsWith('--'));

type Vertical = { name: string; dir: string; build: string };

function verticals(): Vertical[] {
  const members = JSON.parse(execFileSync('pnpm', ['ls', '-r', '--depth', '-1', '--json'], { cwd: root, encoding: 'utf8' })) as { name: string; path: string }[];
  const found: Vertical[] = [];
  for (const m of members) {
    const rel = relative(root, m.path);
    // Gitignored studio scratch projects are workspace members locally and never in a checkout.
    if (rel.startsWith('.builder')) continue;
    const pkg = JSON.parse(readFileSync(join(m.path, 'package.json'), 'utf8')) as { substrat?: { runtimeNeeds?: { build?: string } } };
    const build = pkg.substrat?.runtimeNeeds?.build;
    if (build) found.push({ name: m.name, dir: m.path, build });
  }
  return found.sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Every ignored path in the tree, a wholly ignored directory as one entry. */
function ignored(): Set<string> {
  const out = execFileSync('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { cwd: root, encoding: 'utf8' });
  return new Set(out.split('\0').filter(Boolean));
}

/** What wrangler hands `build.command`: each `node_modules/.bin` from the vertical up, then node's own directory. */
function buildEnv(dir: string): NodeJS.ProcessEnv {
  const bins: string[] = [];
  for (let at = dir; ; at = dirname(at)) {
    bins.push(join(at, 'node_modules', '.bin'));
    if (dirname(at) === at) break;
  }
  return { ...process.env, PATH: [...bins, dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter) };
}

const selected = verticals().filter((v) => only.length === 0 || only.some((o) => o === v.name || resolve(root, o) === v.dir));
if (selected.length === 0) {
  console.error(only.length ? `no workspace vertical declaring a build matches ${only.join(', ')}` : 'no workspace vertical declares substrat.runtimeNeeds.build');
  process.exit(1);
}

if (dryRun) {
  for (const v of selected) {
    console.log(`${v.name}\n  (root) pnpm ${dependencyBuildArgs(root, v.dir).join(' ')}\n  (${relative(root, v.dir)}) ${v.build}`);
  }
  process.exit(0);
}

const baseline = ignored();
const warm = [...baseline].filter((p) => /(^|\/)dist\/$/.test(p) && !p.split('/').includes('node_modules'));
if (warm.length > 0) {
  console.error(
    `this tree is not cold: ${warm.length} built dist director${warm.length === 1 ? 'y exists' : 'ies exist'} (${warm.slice(0, 3).join(', ')}${warm.length > 3 ? ', …' : ''}).\n` +
      'Run it in a fresh checkout after `pnpm install --frozen-lockfile`, as the platform builder starts.',
  );
  process.exit(2);
}

const failed: string[] = [];
for (const [i, v] of selected.entries()) {
  if (i > 0) {
    // Back to the tree as installed: what the last vertical built is gone, the install is kept.
    for (const p of ignored()) if (!baseline.has(p)) rmSync(join(root, p), { recursive: true, force: true });
  }
  console.log(`\n── ${v.name}: the platform build from a cold tree`);
  try {
    execFileSync('pnpm', dependencyBuildArgs(root, v.dir), { cwd: root, stdio: 'inherit' });
    execSync(v.build, { cwd: v.dir, env: buildEnv(v.dir), stdio: 'inherit' });
    console.log(`✓ ${v.name}`);
  } catch {
    console.error(`✗ ${v.name}: its declared build (${v.build}) fails after the builder's dependency build. ` +
      'A workspace package it reads from a built output is outside what apps/builder/src/workspace-build.ts builds.');
    failed.push(v.name);
  }
}
if (failed.length > 0) {
  console.error(`\n${failed.length} of ${selected.length} vertical(s) fail the platform build from a cold tree: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\n${selected.length} vertical(s) build from a cold tree as the platform builds them`);
