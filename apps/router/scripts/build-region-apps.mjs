import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const router = resolve(import.meta.dirname, '..');
const demos = resolve(router, '../../demos');
// celld lacks node:crypto.scrypt. Select the portable implementation from
// Better Auth's own dependency only when bundling this region's issuer.
const issuer = createRequire(resolve(demos, 'auth-server/package.json'));
const betterAuth = createRequire(issuer.resolve('better-auth'));
const portable = resolve(dirname(betterAuth.resolve('@better-auth/utils/password')), 'password.mjs');
const options = {
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  conditions: ['workerd', 'worker', 'import'],
  mainFields: ['module', 'main'],
  external: ['cloudflare:*', 'node:*'],
  logLevel: 'info',
};

for (const app of ['auth-server', 'meridian']) {
  await build({
    ...options,
    entryPoints: [resolve(demos, app, 'region.ts')],
    outfile: resolve(router, '.celld/releases', app + '.txt'),
    alias: app === 'auth-server' ? { '@better-auth/utils/password': portable, crypto: 'node:crypto' } : {},
  });
}

// The smoke entry seeds disposable local KV. Never include it in the fleet.
if (process.argv.includes('--smoke')) {
  const dir = resolve(router, '.celld/smoke');
  await build({
    ...options,
    entryPoints: [resolve(router, 'scripts/region-smoke.mjs')],
    loader: { '.txt': 'text' },
    outfile: resolve(dir, 'main.js'),
  });
  const config = JSON.parse(readFileSync(resolve(router, 'wrangler.celld.jsonc'), 'utf8'));
  writeFileSync(resolve(dir, 'wrangler.json'), JSON.stringify({ ...config, name: 'region-smoke', main: 'main.js' }));
}
