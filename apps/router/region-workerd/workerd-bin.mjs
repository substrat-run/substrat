import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The platform's own workerd binary (never the npm launcher: killing the launcher leaves the native process running). */
export function workerdBin() {
  const pnpm = join(resolve(fileURLToPath(new URL('../../..', import.meta.url))), 'node_modules/.pnpm');
  const platform = `${process.platform}-${process.arch}`;
  const found = readdirSync(pnpm).filter((d) => d.startsWith(`@cloudflare+workerd-${platform}@`)).sort().reverse()
    .map((d) => join(pnpm, d, `node_modules/@cloudflare/workerd-${platform}/bin/workerd`)).find((f) => existsSync(f));
  if (!found) throw new Error(`no workerd binary for ${platform} under node_modules/.pnpm`);
  return found;
}
