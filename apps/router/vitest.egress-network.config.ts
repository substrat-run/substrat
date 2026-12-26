/**
 * The region's app egress against the real network layer, in workerd — `egress-network/`, and nothing else.
 *
 * What a region promises about addresses is workerd's own `network` service judging the address it connects
 * to (private, loopback, link-local and metadata ranges, IPv6 and mapped forms, every redirect hop), so only
 * a real workerd can hold it. `NET_PUBLIC` is the app egress's named network service (allow public only);
 * `NET_LOOPBACK` is the same plus 127.0.0.1, so a first hop can reach a server this config starts and a
 * second hop can be refused. `egress` is the real `RegionEgress` bundled as a deploy bundles it.
 */
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const egress = async () =>
  (
    await build({
      // The entry exports the class alone, as region.ts does: a worker's entry exports no constant.
      stdin: { contents: "export { RegionEgress } from './src/region-egress.ts';", resolveDir: fileURLToPath(new URL('.', import.meta.url).href), loader: 'ts' },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*'],
      write: false,
    })
  ).outputFiles[0]!.text;

/** One server on the machine's loopback; `/r/<url>` answers a redirect to `<url>`. */
async function loopback(): Promise<number> {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/r/')) res.writeHead(302, { location: decodeURIComponent(req.url.slice(3)) }).end();
    else res.end('hello');
  });
  server.unref();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as { port: number }).port;
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2025-01-01',
        bindings: { LOOPBACK_PORT: await loopback() },
        serviceBindings: {
          NET_PUBLIC: { network: { allow: ['public'] } },
          NET_LOOPBACK: { network: { allow: ['public', '127.0.0.1/32'] } },
          EGRESS_OPEN: { name: 'egress-open', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS: { name: 'egress', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
        },
        workers: [
          {
            name: 'egress-open',
            modules: [{ type: 'ESModule', path: 'egress-open.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            serviceBindings: { EGRESS_NET: { network: { allow: ['public', 'local'] } } },
          },
          {
            name: 'egress',
            modules: [{ type: 'ESModule', path: 'egress.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            serviceBindings: { EGRESS_NET: { network: { allow: ['public'] } } },
          },
        ],
      },
    }),
  ],
  test: {
    ...workerdTestTimeout,
    fsModuleCache: false,
    include: ['egress-network/**/*.test.ts'],
    fileParallelism: false,
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
}));
