/**
 * The DEPLOYED worker, run in workerd (#1660) — `test/workerd/`, and nothing else.
 *
 * Every other suite here drives `src/routes.ts` on node against a fake `AUTH` namespace, or
 * the issuer on better-sqlite3 — and none of them runs `src/worker.ts` with the real
 * `AuthServerDO`, which is where `/internal/provision` and `/internal/reconcile` actually
 * write. A claim about what those leave in the issuer's SQLite needs the real one.
 *
 * The config is the one `substrat push` builds from: `resolveWranglerConfig` reads
 * `wrangler.jsonc` exactly as the push does, so a binding dropped there is missing here
 * too. `build` is left out on purpose (the SPA — nothing here requests a static file); the
 * worker still imports the inlined-SPA module, so it is generated here — the same idempotent
 * script `pretypecheck` runs, an empty map when no app is built.
 *
 * And it runs as the platform UPLOADS it (#3695): `tools/workerd-as-uploaded.mjs` applies the push
 * route's decisions to that config, so the main module is the platform's entry, and the delivery
 * broker the uploader supplies (`SUBSTRAT_DELIVERY_BROKER`, forwarding to the one `worker.ts`
 * registers) is bound as it is in production. Built output (the CLI and control-plane-api `dist`):
 * run `pnpm build` first.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { asUploaded } from '../../tools/workerd-as-uploaded.mjs';
import { defineConfig } from 'vitest/config';
import { ISSUER_MAIL_BROKER_BINDING, ISSUER_MAIL_BROKER_ENTRYPOINT } from '@substrat-run/contracts';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
execFileSync(process.execPath, [join(here, 'scripts/gen-assets.mjs')], { stdio: 'ignore' });

const { build: _build, assets: _assets, ...declared } = resolveWranglerConfig(here).cfg;
const derived = await asUploaded(here, { ...declared, main: resolve(here, String(declared.main)) });
const uploaded = resolve(here, String(derived.main));
const testEntry = join(dirname(uploaded), 'issuer-mail-test.mjs');
const uploadedPath = JSON.stringify('./' + basename(uploaded));
const fixturePath = JSON.stringify('./' + relative(dirname(testEntry), join(here, 'test/issuer-mail-fixture.mjs')));
// Service bindings to the main worker follow its name when the pool runs it under a runner name.
writeFileSync(testEntry, `export { default } from ${uploadedPath};\nexport * from ${uploadedPath};\nexport { IssuerMailBrokerCalls } from ${fixturePath};\n`);
const config = join(here, 'node_modules/.cache/workerd-test/wrangler.json');
mkdirSync(dirname(config), { recursive: true });
const compatibilityFlags = Array.isArray(derived.compatibility_flags) ? derived.compatibility_flags : [];
// K-71's partition object, bound for the suite alone: `wrangler.jsonc` neither binds nor migrates
// it until a shared issuer is switched onto its partitions, since a class migration is permanent.
const durableObjects = derived.durable_objects as { bindings?: { name: string; class_name: string }[] } | undefined;
const partitionBinding = { name: 'AUTH_PARTITION', class_name: 'AuthPartitionDO' };
const partitionMigration = { tag: 'k71-partitions-test-only', new_sqlite_classes: ['AuthPartitionDO'] };
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: testEntry,
    durable_objects: { ...durableObjects, bindings: [...(durableObjects?.bindings ?? []), partitionBinding] },
    migrations: [...(Array.isArray(derived.migrations) ? derived.migrations : []), partitionMigration],
    compatibility_flags: [...new Set([...compatibilityFlags, 'enable_ctx_exports'])],
    // The two shared secrets the platform and the router present. Test values; a real
    // deploy has its own injected.
    vars: { ...derived.vars, PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret' },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: config },
    additionalExports: { [ISSUER_MAIL_BROKER_ENTRYPOINT]: 'WorkerEntrypoint' },
    miniflare: {
      serviceBindings: {
        [ISSUER_MAIL_BROKER_BINDING]: { name: String(derived.name), entrypoint: ISSUER_MAIL_BROKER_ENTRYPOINT },
        ISSUER: String(derived.name),
      },
    },
  })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd/**/*.test.ts'],
    // One file at a time, as the old pool's `singleWorker` ran them.
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
