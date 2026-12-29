// What `pnpm install` reads from the platform checkout, copied apart so the builder image installs
// before it copies the sources (builder.Dockerfile). The install is the image's largest layer by
// far; with only these files in front of it, a deploy whose lockfile and manifests are unchanged
// reuses that layer from the build cache, and the registry already holds it.
//
//   node install-inputs.mjs <root> <dir>
//
// Copies, under the same relative paths: pnpm-lock.yaml, pnpm-workspace.yaml, every package.json
// (a manifest that is not a workspace member changes nothing pnpm installs), and every `bin` a
// manifest declares that is a file in the checkout, so pnpm links those as it did when it saw the
// whole tree. A bin under a package's build output does not exist before `pnpm -r build`, here as
// before. Plain node with no dependencies: it runs in the image before anything is installed.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { walk } from './held-store.mjs';

/** The root-relative paths `pnpm install` reads from a checkout at `root`. */
export function installInputs(root) {
  const manifests = walk(root).filter((path) => path === 'package.json' || path.endsWith('/package.json'));
  const inputs = new Set(['pnpm-lock.yaml', 'pnpm-workspace.yaml', ...manifests]);
  for (const manifest of manifests) {
    const pkg = JSON.parse(readFileSync(join(root, manifest), 'utf8'));
    const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
    for (const bin of bins) {
      const path = normalize(join(dirname(manifest), String(bin))).split('\\').join('/');
      if (path.startsWith('..') || !existsSync(join(root, path)) || !lstatSync(join(root, path)).isFile()) continue;
      inputs.add(path);
    }
  }
  return [...inputs].filter((path) => existsSync(join(root, path))).sort();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [root, out] = process.argv.slice(2);
  if (!root || !out) {
    console.error('usage: node install-inputs.mjs <root> <dir>');
    process.exit(2);
  }
  const paths = installInputs(root);
  for (const path of paths) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    copyFileSync(join(root, path), join(out, path));
  }
  console.log(`install-inputs: ${paths.length} file(s)`);
}
