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
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
// @ts-expect-error plain JS
import { EGRESS_DENY } from '../../tools/local-env/capnp.mjs';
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

/** A self-signed certificate for `san` (made with openssl, test only) and an https server on loopback answering with it. */
async function tlsServer(san: string): Promise<{ port: number; cert: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'egress-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-addext', `subjectAltName=${san}`,
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
  const server = createTlsServer({ key: readFileSync(join(dir, 'key.pem')), cert }, (_req, res) => res.end('secure hello'));
  server.unref();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, cert };
}

export default defineConfig(async () => {
  const good = await tlsServer('IP:127.0.0.1,DNS:localhost');
  const wrong = await tlsServer('DNS:other.example');
  const tls = (trusted?: string) => ({ network: { allow: ['public', '127.0.0.1/32'], deny: EGRESS_DENY, tlsOptions: trusted ? { trustedCertificates: [trusted] } : { trustBrowserCas: true } } });
  return {
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: '2025-01-01',
        bindings: { LOOPBACK_PORT: await loopback(), TLS_GOOD_PORT: good.port, TLS_WRONG_PORT: wrong.port },
        serviceBindings: {
          NET_PUBLIC: { network: { allow: ['public'], deny: EGRESS_DENY } },
          NET_TLS_BROWSER_CAS: tls(),
          NET_TLS_TRUSTS_GOOD: tls(good.cert),
          NET_TLS_TRUSTS_WRONG: tls(wrong.cert),
          NET_BARE: { network: { allow: ['public'] } },
          NET_LOOPBACK: { network: { allow: ['public', '127.0.0.1/32'], deny: EGRESS_DENY } },
          EGRESS_OPEN: { name: 'egress-open', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS_CIDR: { name: 'egress-cidr', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS_CLUSTER_OPEN: { name: 'egress-cluster-open', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS_CLUSTER_DENIED: { name: 'egress-cluster-denied', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS_BARE: { name: 'egress-bare', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
          EGRESS: { name: 'egress', entrypoint: 'RegionEgress', props: { app: 'todo', tenant: 'team-a', hosts: ['localhost'], allow: ['localhost'] } },
        },
        workers: [
          {
            // allows two private ranges by CIDR: the loopback probe alone would pass it
            name: 'egress-cidr',
            modules: [{ type: 'ESModule', path: 'egress-cidr.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' },
            serviceBindings: { EGRESS_NET: { network: { allow: ['public', '10.0.0.0/8', '169.254.0.0/16'] } } },
          },
          {
            // a cluster whose other node has a public address the network does not deny
            name: 'egress-cluster-open',
            modules: [{ type: 'ESModule', path: 'egress-cluster-open.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '198.51.100.9', REGION_NODE_COUNT: '1' },
            serviceBindings: { EGRESS_NET: { network: { allow: ['public'], deny: EGRESS_DENY } } },
          },
          {
            name: 'egress-cluster-denied',
            modules: [{ type: 'ESModule', path: 'egress-cluster-denied.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '198.51.100.9', REGION_NODE_COUNT: '1' },
            serviceBindings: { EGRESS_NET: { network: { allow: ['public'], deny: [...EGRESS_DENY, '198.51.100.0/24'] } } },
          },
          {
            name: 'egress-open',
            modules: [{ type: 'ESModule', path: 'egress-open.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' },
            serviceBindings: { EGRESS_NET: { network: { allow: ['public', 'local'] } } },
          },
          {
            name: 'egress',
            modules: [{ type: 'ESModule', path: 'egress.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' },
            serviceBindings: { EGRESS_NET: { network: { allow: ['public'], deny: EGRESS_DENY } } },
          },
          {
            // `public` alone, without the generator's deny: the translated-IPv4 forms are admitted, so the probe closes it
            name: 'egress-bare',
            modules: [{ type: 'ESModule', path: 'egress-bare.mjs', contents: await egress() }],
            compatibilityDate: '2025-01-01',
            bindings: { REGION_CLUSTER_ADDRESSES: '127.0.0.1', REGION_NODE_COUNT: '1', REGION_TEST_LOOPBACK_NODES: 'yes' },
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
};
});
