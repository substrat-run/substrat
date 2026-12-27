import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { excludedSourcePath, sourceSnapshot, SOURCE_BYTES_MAX, type SourceSnapshot } from '@substrat-run/contracts';

/** A tree carrying more than `SOURCE_BYTES_MAX` inline: refused before anything is uploaded. */
export class SourceOverUploadLimit extends Error {
  constructor() {
    super(`source snapshot exceeds the upload limit of ${SOURCE_BYTES_MAX / 1_048_576} MiB, counted as base64`);
  }
}

type Manifest = Record<string, Record<string, string> | undefined>;

function manifestOf(directory: string): Manifest {
  return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as Manifest;
}

const namesIn = (pkg: Manifest, fields: readonly string[]) => fields.flatMap((field) => Object.keys(pkg[field] ?? {}));

/** A setting that lets a name resolve from the workspace root without the root declaring it. */
const HOISTING = /^\s*(?:node-linker\s*[=:]\s*hoisted|shamefully-hoist\s*[=:]\s*true|public-hoist-pattern|publicHoistPattern|nodeLinker\s*:\s*hoisted|shamefullyHoist\s*:\s*true)/m;

function hoistingConfigured(root: string, dir: string): boolean {
  return [join(root, '.npmrc'), join(dir, '.npmrc'), join(root, 'pnpm-workspace.yaml')]
    .some((file) => existsSync(file) && HOISTING.test(readFileSync(file, 'utf8')));
}

/**
 * An app inside a pnpm workspace that does not list it (#4433). The platform runs
 * `pnpm install --frozen-lockfile` at the workspace root, which installs nothing for a directory
 * that is not a member. What the check can prove is narrow: a name in the app's `dependencies`
 * (its runtime imports) that the root does not declare, with no hoisting setting that could bring
 * it in anyway, would fail the build after the upload. Everything else it cannot prove (a name only
 * a dev tool, peer or optional entry lists, or any name when the config hoists) builds today, so it
 * is a note naming the names.
 */
function refuseUnlistedApp(root: string, dir: string): void {
  const app = relative(root, dir).split(sep).join('/');
  const pkg = manifestOf(dir);
  const rootDeclares = new Set(namesIn(manifestOf(root), ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']));
  const absent = (fields: readonly string[]) => [...new Set(namesIn(pkg, fields))].filter((name) => !rootDeclares.has(name)).sort();
  const runtime = absent(['dependencies']);
  const others = absent(['devDependencies', 'peerDependencies', 'optionalDependencies']).filter((name) => !runtime.includes(name));
  const hoisting = hoistingConfigured(root, dir);
  if (runtime.length > 0 && !hoisting) {
    throw new Error([
      `${app} is inside the pnpm workspace at ${root} but is not a member of it, so the platform would install the workspace and not this app.`,
      `The root package.json does not declare: ${runtime.join(', ')}.`,
      `Add it to \`packages\` in ${join(root, 'pnpm-workspace.yaml')}, or give the app its own pnpm-workspace.yaml and pnpm-lock.yaml.`,
    ].join('\n'));
  }
  const unproven = [...runtime, ...others];
  const why = hoisting ? 'a hoisting setting may bring them from the root' : 'they may not be needed by the build';
  console.warn(`note: ${app} is inside the pnpm workspace at ${root} but is not a member of it, and the root package.json does not declare ${unproven.length > 0 ? unproven.join(', ') : 'nothing it needs'}${unproven.length > 0 ? ` (${why})` : ''}. It builds only through the root's declarations; list it in packages in pnpm-workspace.yaml.`);
}

/**
 * The app's directory and the pnpm workspace root it is packaged under: the nearest directory above it
 * holding a `pnpm-workspace.yaml`, unless the app's path inside it is one a snapshot leaves out; the
 * directory itself when there is none. The one walk a push's source upload and the platform-host remedy share.
 */
export function workspaceRootOf(directory: string): { dir: string; root: string } {
  const dir = realpathSync.native(resolve(directory));
  let root = dir;
  let parent = dir;
  while (true) {
    if (existsSync(join(parent, 'pnpm-workspace.yaml'))) {
      if (!excludedSourcePath(relative(parent, dir).split(sep).join('/'))) root = parent;
      break;
    }
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return { dir, root };
}

/**
 * The paths a push uploads from `root`, relative to it, sorted: what git lists (tracked, and untracked
 * but not ignored) less `excludedSourcePath`; outside a git checkout, the disk walked with the same
 * exclusions. THE listing: the source snapshot and the nested-lockfile check both call it, so what the
 * check judges is what is uploaded. A path may name a tracked file deleted on disk; the snapshot skips it.
 */
export function uploadedPaths(root: string): string[] {
  let names: string[];
  try {
    names = execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
    // git prints paths relative to cwd; it must never select an ancestor's unrelated files.
  } catch {
    const walk = (prefix: string): string[] => readdirSync(join(root, prefix)).flatMap((name) => {
      const path = prefix ? `${prefix}/${name}` : name;
      if (excludedSourcePath(path)) return [];
      const stat = lstatSync(join(root, path));
      return stat.isDirectory() ? walk(path) : [path];
    });
    names = walk('');
  }
  return [...new Set(names)].filter((path) => !excludedSourcePath(path)).sort();
}

/**
 * Include workspace manifests and local packages when pushing a monorepo member. With `held`, the
 * contents the platform's builder holds (#4196), a file it holds is named by its SHA-256 instead of
 * carried, and does not count towards the upload limit, which is on what a push sends.
 */
export function collectSourceSnapshot(directory: string, held?: Pick<ReadonlySet<string>, 'has'>): SourceSnapshot {
  const { dir, root } = workspaceRootOf(directory);
  let included: string[] | undefined;
  if (root !== dir) {
    // Resolve the workspace graph without installing or building anything. Include
    // nested browser packages as well as the vertical's declared dependencies.
    // A constant shell command also resolves pnpm.cmd on Windows; no project input is interpolated.
    let listed: string;
    try {
      listed = execSync('pnpm -r list --depth -1 --json',
        { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (cause) {
      throw new Error(`${relative(root, dir) || '.'} is inside the pnpm workspace at ${root}, and reading that workspace's members needs pnpm: \`pnpm -r list\` failed. Install pnpm (corepack enable) where this runs.`, { cause });
    }
    const members = JSON.parse(listed) as Array<{ name?: string; path: string }>;
    // Resolve Windows short-name aliases as well as separators before comparing paths.
    for (const member of members) member.path = realpathSync.native(resolve(member.path));
    const byName = new Map(members.filter((m) => m.name).map((m) => [m.name!, m]));
    if (!members.some((m) => m.path === dir)) refuseUnlistedApp(root, dir);
    const selected = new Set(members.filter((m) => {
      const child = relative(dir, m.path);
      return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
    }).map((m) => m.path));
    selected.add(dir);
    const queue = [...selected];
    for (const path of queue) {
      const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as Record<string, Record<string, string>>;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies };
      for (const name of Object.keys(deps)) {
        const member = byName.get(name);
        if (member && !selected.has(member.path)) { selected.add(member.path); queue.push(member.path); }
      }
    }
    included = [...selected].map((p) => `${relative(root, p).split(sep).join('/')}/`);
  }
  const names = uploadedPaths(root);
  const gitExecutable = new Set<string>();
  if (process.platform === 'win32') {
    try {
      const modes = execFileSync('git', ['-C', root, 'ls-files', '--stage', '-z', '--', '.'],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      for (const entry of modes.split('\0')) {
        const match = /^100755 [0-9a-f]+ \d\t(.+)$/.exec(entry);
        if (match) gitExecutable.add(match[1]!);
      }
    } catch { /* not a git checkout: no modes to read */ }
  }
  const files: SourceSnapshot['files'] = [];
  let bytes = 0;
  const own = `${relative(root, dir).split(sep).join('/')}/`;
  for (const path of names) {
    if (included && path.includes('/') && !path.startsWith('tools/') && !path.startsWith('scripts/') && !included.some((prefix) => path.startsWith(prefix))) continue;
    // A dependency package is only built (`tsc` over its `src`), never tested, so its tests
    // and changelog are bytes every hop carries for nothing. The vertical's own tree stays whole.
    const pkg = included && !path.startsWith(own) ? included.find((prefix) => path.startsWith(prefix)) : undefined;
    if (pkg && /^(?:test\/|CHANGELOG\.md$)/.test(path.slice(pkg.length))) continue;
    const absolute = join(root, path);
    if (!existsSync(absolute)) continue; // tracked deletion
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error(`source snapshot refuses symlink: ${path}`);
    if (!stat.isFile()) continue;
    const real = realpathSync.native(absolute);
    if (!real.startsWith(`${root}${sep}`)) throw new Error(`source path escapes the project: ${path}`);
    const executable = process.platform === 'win32' ? gitExecutable.has(path) : Boolean(stat.mode & 0o111);
    const encoded = Math.ceil(stat.size / 3) * 4;
    // Judged by size before the read: a file over the limit alone is never one the builder holds.
    if (encoded > SOURCE_BYTES_MAX || (!held && bytes + encoded > SOURCE_BYTES_MAX)) throw new SourceOverUploadLimit();
    const content = readFileSync(real);
    if (held) {
      const sha256 = createHash('sha256').update(content).digest('hex');
      if (held.has(sha256)) {
        files.push({ path, sha256, executable });
        continue;
      }
    }
    bytes += encoded;
    if (bytes > SOURCE_BYTES_MAX) throw new SourceOverUploadLimit();
    files.push({ path, base64: content.toString('base64'), executable });
  }
  return sourceSnapshot.parse({ files, directory: relative(root, dir).split(sep).join('/') || '.' });
}
