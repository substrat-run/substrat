// The builder's held files (#4196): every file of the platform checkout this builder was deployed
// from, kept by content so a push need not send it. Plain node with no dependencies. The image runs
// it straight after `COPY . .`, before `pnpm -r build` can change a file in the tree; the install
// before it wrote only under node_modules, which is never walked.
//
//   node held-store.mjs store <root> <dir>     the image: copy every file under <root> to <dir>/<sha256>
//   node held-store.mjs index <root> <file>    the deploy: write the hashes the image will hold
//
// The index is written from the deploy's own checkout (its tracked files, less what .dockerignore
// keeps out of the image), and the image is built from that same checkout in the same deploy, so
// every hash the index lists is a file the store holds. Nothing depends on that being exact: the
// builder hashes a held file again as it stages it, and a client refused for a file it named
// sends the tree again inline.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Directories never walked: what the image has none of before install, or must not carry. */
const SKIPPED = new Set(['.git', 'node_modules']);

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Every regular file under `root`, as root-relative paths with `/`. Symlinks are not followed. */
export function walk(root, prefix = '') {
  return readdirSync(join(root, prefix)).sort().flatMap((name) => {
    if (SKIPPED.has(name)) return [];
    const path = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) return walk(root, path);
    return stat.isFile() ? [path] : [];
  });
}

/** Copies each file under `root` to `dir/<sha256>`, once per content. Answers how many contents it holds. */
export function store(root, dir) {
  mkdirSync(dir, { recursive: true });
  const held = new Set();
  for (const path of walk(root)) {
    const hash = sha256(readFileSync(join(root, path)));
    if (held.has(hash)) continue;
    copyFileSync(join(root, path), join(dir, hash));
    held.add(hash);
  }
  return held.size;
}

/**
 * The patterns of a .dockerignore, as tests on a root-relative path: a path is out of the image when
 * a pattern matches it or one of the directories above it. Docker's `**`, `*` and `?`; the file
 * uses no `!` exception, and one is refused rather than read wrongly.
 */
export function dockerIgnored(text) {
  const patterns = text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  const tests = patterns.map((pattern) => {
    if (pattern.startsWith('!')) throw new Error(`held-store: .dockerignore exception ${pattern} is not supported`);
    const body = pattern.replace(/^\/+/, '').replace(/\/+$/, '').split(/(\*\*\/|\*\*|\*|\?)/).map((part) => {
      if (part === '**/') return '(?:.*/)?';
      if (part === '**') return '.*';
      if (part === '*') return '[^/]*';
      if (part === '?') return '[^/]';
      return part.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }).join('');
    return new RegExp(`^${body}$`);
  });
  return (path) => {
    const segments = path.split('/');
    for (let n = 1; n <= segments.length; n++) {
      const prefix = segments.slice(0, n).join('/');
      if (tests.some((test) => test.test(prefix))) return true;
    }
    return false;
  };
}

/** The index of what an image built from `root` holds: its tracked files, less what .dockerignore keeps out. */
export function index(root) {
  const ignore = existsSync(join(root, '.dockerignore')) ? dockerIgnored(readFileSync(join(root, '.dockerignore'), 'utf8')) : () => false;
  const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean);
  const files = new Set();
  for (const path of tracked) {
    if (ignore(path) || path.split('/').some((s) => SKIPPED.has(s))) continue;
    const absolute = join(root, path);
    if (!existsSync(absolute) || !lstatSync(absolute).isFile()) continue; // a tracked deletion, or a symlink
    files.add(sha256(readFileSync(absolute)));
  }
  const sorted = [...files].sort();
  return { id: sha256(sorted.join('\n')), files: sorted };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [mode, root, out] = process.argv.slice(2);
  if (mode === 'store' && root && out) {
    console.log(`held-store: holds ${store(root, out)} file contents`);
  } else if (mode === 'index' && root && out) {
    const written = index(root);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(written));
    console.log(`held-store: index ${written.id.slice(0, 12)} lists ${written.files.length} file contents`);
  } else {
    console.error('usage: node held-store.mjs store <root> <dir> | index <root> <file>');
    process.exit(2);
  }
}
