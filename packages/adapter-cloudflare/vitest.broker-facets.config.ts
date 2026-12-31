/**
 * Track B (#3466): the delivery broker's supervisor and its facet, in workerd — `broker-facets/`,
 * and nothing else.
 *
 * The fixture script (`broker-facets/fixture/worker.ts`) is platform code only: its broker class is
 * `defineDeliveryBrokerSupervisorDO`. The broker's code (`broker-facets/fixture/facet.ts`, the
 * platform broker in facet mode) is bundled here, once, into one text var the supervisor loads inert
 * through the Worker Loader.
 *
 * Its own config, beside the scope's (`vitest.scope-facets.config.ts`), so the two suites' fixtures
 * never share a wrangler file. Built output (kernel and contracts `dist`): run their build first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { bundledEntry } from '../../tools/bundled-entry.mjs';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'broker-facets', 'fixture');

const config = join(here, 'node_modules/.cache/broker-facets/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    name: 'broker-facets-fixture',
    main: join(fixture, 'worker.ts'),
    // Facets and the Worker Loader, at the date the Track B spikes ran on.
    compatibility_date: '2026-07-01',
    compatibility_flags: ['nodejs_compat'],
    durable_objects: {
      bindings: [
        { name: 'BROKER', class_name: 'BrokerDO' },
        { name: 'OBSERVED_BROKER', class_name: 'ObservedBrokerDO' },
        { name: 'FAKE_SCOPE', class_name: 'FakeScopeDO' },
        { name: 'FAKE_SUPERVISED_SCOPE', class_name: 'FakeSupervisedScopeDO' },
        { name: 'SCRATCH', class_name: 'ScratchDO' },
        { name: 'RELAY_BROKER', class_name: 'RelayBrokerDO' },
        { name: 'TWO_FORM_BROKER', class_name: 'TwoFormBrokerDO' },
        { name: 'MOVING_BROKER', class_name: 'MovingBrokerDO' },
      ],
    },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['BrokerDO', 'ObservedBrokerDO', 'FakeScopeDO', 'FakeSupervisedScopeDO', 'ScratchDO', 'RelayBrokerDO'] }, { tag: 'v2', new_sqlite_classes: ['TwoFormBrokerDO'] }, { tag: 'v3', new_sqlite_classes: ['MovingBrokerDO'] }],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: {
      BROKER_FACET_BUNDLE: new TextDecoder().decode(await bundledEntry(join(fixture, 'facet.ts'), { nodeCompat: true })),
      SUBSTRAT_VERSION_ID: '01JTESTBR0KERRE1EASE000000A',
    },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['broker-facets/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
