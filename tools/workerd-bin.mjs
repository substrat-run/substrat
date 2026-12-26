import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The workerd binary of the version this repo's workerd test stack pins: the one miniflare, behind
 * `@cloudflare/vitest-plugin` in adapter-cloudflare, depends on. It is the platform's own binary, not the npm
 * launcher in front of it (killing the launcher leaves the native process running). WORKERD_BIN overrides.
 */
export function workerdBin() {
  if (process.env.WORKERD_BIN) return process.env.WORKERD_BIN;
  const root = fileURLToPath(new URL('..', import.meta.url));
  const from = (dir) => createRequire(join(realpathSync(dir), 'x.js'));
  const plugin = from(join(root, 'packages/adapter-cloudflare/node_modules/@cloudflare/vitest-plugin'));
  return from(dirname(plugin.resolve('miniflare/package.json')))('workerd').default;
}
