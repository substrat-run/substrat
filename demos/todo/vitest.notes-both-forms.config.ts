/**
 * #3466: Notes' checked-in entry, which runs both scope classes (`scopes: "new-supervised"`), in local
 * workerd (`test/workerd-notes-both-forms/`).
 *
 * The suite stands here because Notes has no workerd pool of its own and Todo already runs Notes' source in
 * one (`vitest.plugin-releases.config.ts`). The script's config is what a push derives from Notes' package.json
 * (`resolveWranglerConfig`), the second class and its binding among it, and the facet is the one a push packages.
 * Built output (the CLI and every package Notes imports): build first.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { resolveWranglerConfig } from '@substrat-run/cli/dist/push.js';
import { bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const notes = join(here, '../notes');
const out = join(here, '.workerd-uploaded', 'notes-both-forms');
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, 'test-worker.ts'),
  `// Notes' entry as it is, and as an install made before the second class has it: the object form alone.
import notes from '../../../notes/src/worker.generated.js';
export * from '../../../notes/src/worker.generated.js';
export default {
  fetch: (request: Request, env: any, ctx: ExecutionContext) =>
    notes.fetch(request, new URL(request.url).hostname === 'before.test' ? { ...env, SCOPE_SUPERVISED: undefined } : env, ctx),
};
`,
);

const { build: _build, assets: _assets, ...derived } = resolveWranglerConfig(notes).cfg;
const config = join(here, 'node_modules/.cache/workerd-test/notes-both-forms.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...derived,
    main: join(out, 'test-worker.ts'),
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((derived.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    worker_loaders: [{ binding: 'SCOPE_LOADER' }],
    vars: { PLATFORM_SECRET: 'test-platform-secret', ROUTER_SECRET: 'test-router-secret', SUBSTRAT_VERSION_ID: '01JTESTN0TESB0THF0RMS00000', SCOPE_FACET: await bundleScopeFacet(notes) },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  // By a name the suite's types declare: Notes' source lies outside Todo's tsconfig root.
  resolve: { alias: { 'notes-provision': join(notes, 'src/provision.ts') } },
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-notes-both-forms/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
