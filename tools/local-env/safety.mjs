/**
 * The checks that keep the environment from touching what it did not make: which folder it may write
 * to or remove, which process it may signal, and which numbers it accepts as ceilings.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

/** The file `start` writes first in a folder it made. Only a folder holding it is ever removed. */
export const MARKER = '.substrat-local-env';
const MARKER_TEXT = 'substrat local-env data folder: written by tools/local-env, safe to remove with `reset`\n';

const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/**
 * Whether `home` may be this environment's data folder, or why not (throws). Absolute; never `/`, the
 * user's home, the repository, a parent of either, or anything inside the repository; never a symlink;
 * and either absent, empty (`start` only) or holding the marker this tool wrote.
 *
 * @param {string} home
 * @param {{ repo: string, user?: string, mayCreate?: boolean }} where  `mayCreate`: `start`, which makes the folder
 */
export function assertHome(home, { repo, user = homedir(), mayCreate = false }) {
  if (typeof home !== 'string' || home.trim() === '' || !isAbsolute(home)) {
    throw new Error(`LOCAL_ENV_DIR must be an absolute path (got ${JSON.stringify(home)})`);
  }
  const p = resolveReal(resolve(home));
  const r = resolveReal(resolve(repo));
  const u = resolveReal(resolve(user));
  if (p === sep || within(r, p) || within(u, p) || within(p, r)) {
    throw new Error(`refusing ${p}: it is, contains or lies inside the repository or the user's home`);
  }
  if (!existsSync(p) && !lstatOrNull(p)) return p;
  const st = lstatSync(p);
  if (st.isSymbolicLink()) throw new Error(`refusing ${p}: it is a symbolic link`);
  if (!st.isDirectory()) throw new Error(`refusing ${p}: it is not a directory`);
  const entries = readdirSync(p);
  if (entries.includes(MARKER) && readFileSync(join(p, MARKER), 'utf8').startsWith('substrat local-env data folder')) return p;
  if (entries.length === 0 && mayCreate) return p;
  throw new Error(`refusing ${p}: this environment did not make it (no ${MARKER} marker in it)`);
}
/** `p` with every symlink in its existing part followed, so an alias of the repository is the repository. */
function resolveReal(p) {
  const rest = [];
  let at = p;
  while (!lstatOrNull(at) && dirname(at) !== at) {
    rest.unshift(at.slice(dirname(at).length + 1));
    at = dirname(at);
  }
  // The final component is judged as itself below (a symlink there is refused), not followed.
  if (rest.length === 0 && lstatOrNull(at)?.isSymbolicLink()) return join(realpathSync(dirname(at)), at.slice(dirname(at).length + 1));
  return join(realpathSync(at), ...rest);
}
const lstatOrNull = (p) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

/** Written by `start` once the folder exists and has passed `assertHome`. */
export const writeMarker = (home) => writeFileSync(join(home, MARKER), MARKER_TEXT);

/** The command line of `pid`, or null when no such process. */
export function commandOf(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  const line = r.status === 0 ? r.stdout.trim() : '';
  return line === '' ? null : line;
}

/** Is `pid` a live process whose command line holds `needle`? A reused pid is not. */
export const isOurs = (pid, needle) => holds(commandOf(pid), needle);

/** `needle` stands in `command` as whole words: `keeper /tmp/env` is not `keeper /tmp/env2`. */
export function holds(command, needle) {
  if (!command) return false;
  for (let i = command.indexOf(needle); i !== -1; i = command.indexOf(needle, i + 1)) {
    const before = i === 0 ? ' ' : command[i - 1];
    const after = command[i + needle.length] ?? ' ';
    if (/[\s=]/.test(before) && /\s/.test(after)) return true;
  }
  return false;
}

/** A positive number from the environment, or the default; a value that is not one is refused, never read as 0 or NaN. */
export function positive(name, fallback, env = process.env) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number (got ${JSON.stringify(raw)})`);
  return n;
}

/** What a child gets of the shell's environment: the few things a process needs, never a credential. */
export function childEnv(extra = {}, env = process.env) {
  const keep = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'USER'];
  // The environment's own settings (ports, ceilings) go too: the keeper reads them as the launcher did.
  const own = Object.keys(env).filter((k) => k.startsWith('LOCAL_ENV_'));
  return { ...Object.fromEntries([...keep, ...own].filter((k) => env[k] !== undefined).map((k) => [k, env[k]])), ...extra };
}
