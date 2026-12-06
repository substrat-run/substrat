import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

/**
 * The pnpm arguments a source build runs at the workspace root before the vertical's own build:
 * the `build` script of every workspace package that a member AT OR UNDER the vertical's
 * directory depends on, those members themselves excluded (their build is the vertical's
 * declared one, run later inside `wrangler deploy --dry-run`).
 *
 * The vertical's own package alone (`<name>^...`) is not enough. A vertical's browser app is a
 * workspace member of its own (`demos/todo/app`), and its declared build compiles the app, so the
 * app's workspace dependencies must be built too. Selecting the vertical alone left them cold: a
 * package whose types live in its `dist` (`@substrat-run/elements`) is absent in a fresh build
 * container, and the app's `tsc` failed on every `wa-*` element. A vertical whose app depended
 * only on what the vertical itself depends on (ticket0, manyfold) passed by coincidence.
 *
 * pnpm keeps a selected member that another selected member depends on, so this selects a
 * superset of what `<name>^...` did. `tools/cold-app-build.mts` runs the same arguments from a
 * cold tree in CI.
 */
export function dependencyBuildArgs(workspaceRoot: string, dir: string): string[] {
  const rel = relative(workspaceRoot, dir).split(sep).join('/');
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`the vertical (${dir}) is outside the workspace (${workspaceRoot})`);
  const under = rel === '' ? './**' : `./${rel}/**`;
  void under; // REPRO ONLY: the old filter, to show cold-app-build red on it
  const name = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string }).name;
  return ['--filter', `${name}^...`, '--if-present', 'run', 'build'];
}
