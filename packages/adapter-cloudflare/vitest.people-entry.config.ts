/**
 * K-63, #3466: a GENERATED entry that declares a people profile and runs both scope classes, in workerd —
 * `people-entry/`, and nothing else.
 *
 * The fixture (`people-entry/fixture`) is an app that takes its people from another. Its entry is not
 * checked in: this config renders it with the current `renderEntry` when the suite starts, as
 * `vitest.store-entry.config.ts` does, so the suite runs what the generator writes today: `ScopeDO` (the
 * object form) and `SupervisedScopeDO` (the supervisor), each handed the read of the profile copy, over the
 * real `IdentityDO`. The facet's code is the CLI's `bundleScopeFacet`, what an upload carries.
 *
 * Built output (this package, the CLI, model-emit and vertical-host `dist`), like every caller of those
 * packages from a config: run `pnpm build` first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { renderEntry } from '@substrat-run/model-emit';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'people-entry', 'fixture');

// As in `vitest.store-entry.config.ts`: this package by name, from inside itself. Gitignored.
const self = join(fixture, 'node_modules', '@substrat-run', 'adapter-cloudflare');
mkdirSync(self, { recursive: true });
writeFileSync(join(self, 'package.json'), JSON.stringify({ name: '@substrat-run/adapter-cloudflare', type: 'module', main: 'index.js' }));
writeFileSync(join(self, 'index.js'), "export * from '../../../../../dist/index.js';\n");

const out = join(fixture, '.workerd-uploaded', 'worker.generated.ts');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  renderEntry({
    name: 'fixture-people-vertical',
    sources: ['spec/model.ts', 'perms.ts'],
    provision: '../perms.js',
    envSpec: false,
    operations: [{ from: '../spec/model.js', names: ['fixtureOperations'] }],
    ownerRole: 'owner',
    people: { master: 'todo', resolve: 'todo/resolve-person', profile: 'todo/person-profile' },
    supervisor: { app: 'people-fixture', newScopesOnly: true },
  }),
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(fixture).cfg;
const bindings = (derived.durable_objects as { bindings: { name: string; class_name: string }[] }).bindings;
const config = join(here, 'node_modules/.cache/people-entry/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    name: 'fixture-people-vertical',
    main: out,
    durable_objects: { bindings: [...bindings, { name: 'SCOPE_SUPERVISED', class_name: 'SupervisedScopeDO' }] },
    migrations: [...(derived.migrations as object[]), { tag: 'people-supervised', new_sqlite_classes: ['SupervisedScopeDO'] }],
    // Facets and the Worker Loader, at the date the scope-facets suite runs on.
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: { PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret', SCOPE_FACET: await bundleScopeFacet(fixture) },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['people-entry/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
