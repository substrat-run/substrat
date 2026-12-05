/**
 * Track B (#3466): the delivery broker's facet as the CLI packages it, in local workerd —
 * `test/workerd-broker/`, and nothing else.
 *
 * The broker's code is what a supervised upload would carry for the broker: `bundleBrokerFacet` over
 * Todo, the platform broker bundled from the adapter-cloudflare and kernel Todo pins into one module,
 * handed to the script as the `SUBSTRAT_BROKER_FACET` var that `brokerFacetCodeFrom` reads. No upload
 * carries it yet; this suite holds the module a later one would.
 *
 * Its own pool, beside the supervised entry's (`vitest.supervised.config.ts`): a second file in one
 * workerd pool breaks the first, and the two scripts share nothing. The script is the suite's own
 * (`test/workerd-broker/worker.ts`), not Todo's entry: the generated entry does not serve a broker
 * through the supervisor yet.
 *
 * Built output (the CLI and every package Todo imports): run their build first.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { bundleBrokerFacet } from '@substrat-run/cli/dist/broker-facet.js';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { slug } = (JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { substrat: { slug: string } }).substrat;

const config = join(here, 'node_modules/.cache/workerd-test/broker-facet.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    name: `${slug}-broker-facet`,
    main: join(here, 'test/workerd-broker/worker.ts'),
    // Facets and the Worker Loader, at the date the Track B spikes and the broker-facets suite ran.
    compatibility_date: '2026-07-01',
    compatibility_flags: ['nodejs_compat'],
    durable_objects: {
      bindings: [
        { name: 'BROKER', class_name: 'BrokerDO' },
        { name: 'SCOPE', class_name: 'FakeScopeDO' },
      ],
    },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['BrokerDO', 'FakeScopeDO'] }],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: {
      SUBSTRAT_VERTICAL: slug,
      SUBSTRAT_VERSION_ID: '01JTESTBR0KERPACKAGED0000A',
      SUBSTRAT_BROKER_FACET: await bundleBrokerFacet(here),
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-broker/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
