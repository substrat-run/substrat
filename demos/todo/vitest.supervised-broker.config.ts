/**
 * Track B (#3466): Todo served with both supervised opt-ins, `substrat.entry.scopes` and
 * `substrat.entry.broker`, in local workerd — `test/workerd-supervised-broker/`, and nothing else.
 *
 * Neither opt-in is in Todo's package.json, and its checked-in entry stays the scope class as one
 * object. So, as `vitest.supervised.config.ts` does, the entry under test is rendered here by
 * model-emit's `renderEntry` from Todo's own declaration, with `supervisor: { app, broker: true }`
 * added. That config's guard is repeated first: the declaration as it stands must render the checked-in
 * `src/worker.generated.ts` byte for byte, so what runs is Todo's entry and not a hand-written copy.
 *
 * The script's bindings are `substrat serve`'s own (`localConfigFor` with both facets): the scope
 * supervisor and its loader, and the broker's supervisor bound as `SUBSTRAT_DELIVERY_BROKER` with its
 * local migration. One thing is swapped, on purpose: the packaged broker (`bundleBrokerFacet` over
 * Todo) reaches the broker's supervisor as a Text module the test worker publishes under
 * `BROKER_FACET_KEY`, the way an upload would carry it, rather than the var `serve` binds. Two
 * additions make a local run deliver: `SUBSTRAT_DELIVERY_HANDOFF=always`, since there is no control
 * plane to tell a scope its mode, and a control plane's address for the broker alone, which the suite
 * answers itself.
 *
 * Everything is written to `.workerd-uploaded/supervised-broker/` (gitignored). Built output
 * (model-emit, the CLI and every package Todo imports): run their build first.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { bundleBrokerFacet } from '@substrat-run/cli/dist/broker-facet.js';
import { bundleScopeFacet } from '@substrat-run/cli/dist/scope-facet.js';
import { localConfigFor } from '@substrat-run/cli/dist/serve.js';
import { renderEntry, type EntryConfig } from '@substrat-run/model-emit';
import { defineConfig } from 'vitest/config';
import { workerdTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '.workerd-uploaded', 'supervised-broker');
mkdirSync(out, { recursive: true });

interface Declaration {
  out: string;
  model: string;
  operations: string;
  ownerRole: string;
  join?: string;
  world?: string;
  document?: string;
  routes?: string;
  refreshTokens?: boolean;
}
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; name: string; permissions: string; entry: Declaration & Record<string, unknown> };
};
const { slug, name, permissions, entry: decl } = pkg.substrat;
const MAPPED = new Set(['out', 'model', 'operations', 'ownerRole', 'join', 'world', 'document', 'routes', 'refreshTokens']);
const unmapped = Object.keys(decl).filter((k) => !MAPPED.has(k));
if (unmapped.length) throw new Error(`vitest.supervised-broker.config.ts: map substrat.entry.${unmapped.join(', ')} before running`);

const specifier = (dir: string, file: string) => {
  const rel = relative(dir, join(here, file)).split('\\').join('/').replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
};
const configAt = (dir: string, envSpec: boolean): EntryConfig => ({
  name,
  sources: ['package.json', decl.model, permissions],
  provision: specifier(dir, permissions),
  envSpec,
  operations: [{ from: specifier(dir, decl.model), names: [decl.operations] }],
  ownerRole: decl.ownerRole,
  ...(decl.join !== undefined ? { join: decl.join } : {}),
  ...(decl.world !== undefined ? { world: specifier(dir, decl.world) } : {}),
  ...(decl.document !== undefined ? { document: specifier(dir, decl.document) } : {}),
  ...(decl.routes !== undefined ? { routes: specifier(dir, decl.routes) } : {}),
  ...(decl.refreshTokens ? { refreshTokens: true } : {}),
});

// The guard: this mapping renders Todo's checked-in entry exactly.
const checkedIn = readFileSync(join(here, decl.out), 'utf8');
const envSpec = [false, true].find((e) => renderEntry(configAt(join(here, dirname(decl.out)), e)) === checkedIn);
if (envSpec === undefined) {
  throw new Error(`vitest.supervised-broker.config.ts: Todo's declaration no longer renders ${decl.out}; run \`pnpm lint:entry\`, or map what changed`);
}

writeFileSync(join(out, 'worker.generated.ts'), renderEntry({ ...configAt(out, envSpec), supervisor: { app: slug, broker: true } }));
writeFileSync(join(out, 'broker-facet.txt'), await bundleBrokerFacet(here));
writeFileSync(
  join(out, 'test-worker.ts'),
  `// The rendered entry, the packaged broker published from a Text module, and the broker's control plane. Never part of an upload.
import brokerFacet from './broker-facet.txt';
import { BROKER_FACET_KEY } from '@substrat-run/adapter-cloudflare';
import { DeliveryBrokerDO as Rendered } from './worker.generated.js';

(globalThis as Record<symbol, unknown>)[Symbol.for(BROKER_FACET_KEY)] = brokerFacet;

export * from './worker.generated.js';
export { default } from './worker.generated.js';

/** The rendered broker supervisor, given a control plane's address the suite answers; the scopes get none. */
export class DeliveryBrokerDO extends Rendered {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, CONTROL_PLANE_URL: 'https://control-plane.todo-broker.test' } as never);
  }
}
`,
);

// `substrat serve`'s config for both opt-ins, then the swaps the header names.
const served = localConfigFor(here, 'test-platform-secret', {}, await bundleScopeFacet(here), 'served as a Text module below');
const { assets: _assets, build: _build, vars, ...rest } = served as Record<string, unknown> & { vars: Record<string, string> };
const { SUBSTRAT_BROKER_FACET: _var, ...kept } = vars;
const config = join(here, 'node_modules/.cache/workerd-test/supervised-broker.json');
mkdirSync(dirname(config), { recursive: true });
writeFileSync(
  config,
  JSON.stringify({
    ...rest,
    main: join(out, 'test-worker.ts'),
    // Facets and the Worker Loader, at the date the Track B spikes and the scope-facets suite ran.
    compatibility_date: '2026-07-01',
    compatibility_flags: [...new Set([...((rest.compatibility_flags as string[] | undefined) ?? []), 'nodejs_compat'])],
    vars: { ...kept, SUBSTRAT_DELIVERY_HANDOFF: 'always', SUBSTRAT_VERSION_ID: '01JTESTSVPRVBR0KER000000AA' },
  }),
);

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: config } })],
  test: {
    ...workerdTestTimeout,
    // vitest 5.0.4+ turns the module cache on by default, which crashes the workerd pool (WebSocket 1009).
    fsModuleCache: false,
    include: ['test/workerd-supervised-broker/**/*.test.ts'],
    fileParallelism: false,
    // A rejection nobody handles fails its test; one an RPC caller awaited does not (#2131).
    setupFiles: ['../../tools/vitest/workerd-rejections.mjs'],
  },
});
