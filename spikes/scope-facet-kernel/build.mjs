// Bundles the facet's code (kernel + todo modules) into one inert text module, and the supervisor
// around it. `node build.mjs` -> dist/scope-bundle.txt, dist/supervisor.js, and prints both sizes.
import { build } from 'esbuild';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
const common = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2024',
  conditions: ['workerd', 'worker', 'browser', 'import'],
  external: ['cloudflare:*', 'node:*'],
  logLevel: 'warning',
  minify: process.argv.includes('--minify'),
};
await build({ ...common, entryPoints: ['src/scope-entry.ts'], outfile: 'dist/scope-bundle.txt', loader: { '.txt': 'text' } });
await build({ ...common, entryPoints: ['src/supervisor.ts'], outfile: 'dist/supervisor.js', external: [...common.external, './scope-bundle.txt'] });
const sha = createHash('sha256').update(readFileSync('dist/scope-bundle.txt')).digest('hex');
const info = {
  scopeBundleBytes: statSync('dist/scope-bundle.txt').size,
  scopeBundleSha256: sha,
  supervisorBytes: statSync('dist/supervisor.js').size,
  minified: common.minify,
};
writeFileSync('dist/build.json', JSON.stringify(info, null, 2));
console.log(JSON.stringify(info));
