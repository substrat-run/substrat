/**
 * Track B (#3466): Todo served with both supervised opt-ins, `substrat.entry.scopes` and
 * `substrat.entry.broker`, in local workerd — `test/workerd-supervised-broker/`, and nothing else.
 *
 * Todo's package.json starts only new scopes in a facet, and does not opt its broker in. So, as `vitest.supervised.config.ts` does, the entry under test is rendered here by
 * model-emit's `renderEntry` from Todo's own declaration, with `supervisor: { app, broker: true }`
 * in place of its own. That config's guard is repeated first: the declaration as it stands must render the checked-in
 * `src/worker.generated.ts` byte for byte, so what runs is Todo's entry and not a hand-written copy.
 *
 * The script's bindings are `substrat serve`'s own (`localConfigFor` with both facets): the scope
 * supervisor and its loader, and the broker's supervisor bound as `SUBSTRAT_DELIVERY_BROKER` with its
 * local migration, its facet the actual packaged broker (`bundleBrokerFacet` over Todo, about 1 MB)
 * in the `SUBSTRAT_BROKER_FACET` var, as `serve` passes it. Nothing stands in for it, and no Text
 * module is published: the fallback to one is `test/workerd-broker/`'s to test.
 *
 * The runtime mode, exactly: `SUBSTRAT_DELIVERY_HANDOFF=always` script-wide, since no control plane
 * tells a local scope its mode, so every commit is handed off with every receiver owed. A control
 * plane's address is given to the broker's supervisor alone, test-locally (the test worker's
 * `DeliveryBrokerDO`), and the suite answers it itself, since the lake receiver asks one. The scope
 * supervisor runs on serve's own vars, unchanged: the platform credential serve binds for the local
 * internal routes, serve's local-serve marker, and no control plane, and the suite asks the supervisor
 * itself that it holds exactly that. Its scope is the dev node serve provisions, so the marker is its
 * evidence of a standalone script (`localServeStandalone`). No release flag is involved.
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
  door?: string;
  refreshTokens?: boolean;
  signUp?: { role: string; admits?: string; record?: string; setting?: string };
  scopes?: 'new-supervised';
}
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as {
  substrat: { slug: string; name: string; permissions: string; entry: Declaration & Record<string, unknown> };
};
const { slug, name, permissions, entry: decl } = pkg.substrat;
// #4395: the entry serves the client the app declares, as the tool reads it: the committed file.
const clientOut = (pkg.substrat as { client?: { out?: string } }).client?.out;
const client = clientOut !== undefined ? readFileSync(join(here, clientOut), 'utf8') : undefined;
const MAPPED = new Set(['out', 'model', 'operations', 'ownerRole', 'join', 'world', 'document', 'routes', 'door', 'refreshTokens', 'signUp', 'scopes']);
const unmapped = Object.keys(decl).filter((k) => !MAPPED.has(k));
if (unmapped.length) throw new Error(`vitest.supervised-broker.config.ts: map substrat.entry.${unmapped.join(', ')} before running`);

const specifier = (dir: string, file: string) => {
  const rel = relative(dir, join(here, file)).split('\\').join('/').replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
};
/**
 * The two facts the tool reads from the provision module rather than the declaration: whether it
 * exports `envSpec`, whether its modules delegate to another app on the `peer` channel (D-96,
 * `delegations`), and whether an offer of theirs holds keys a person's call opens (D-89, `offers`). The
 * guard below tries each combination and keeps the one that renders the checked-in entry.
 */
interface ModuleFacts {
  envSpec: boolean;
  delegations: boolean;
  offers: boolean;
}
const FACT_PAIRS: ModuleFacts[] = [false, true].flatMap((envSpec) =>
  [false, true].flatMap((delegations) => [false, true].map((offers) => ({ envSpec, delegations, offers }))),
);
const configAt = (dir: string, { envSpec, delegations, offers }: ModuleFacts): EntryConfig => ({
  name,
  sources: ['package.json', decl.model, permissions],
  provision: specifier(dir, permissions),
  envSpec,
  operations: [{ from: specifier(dir, decl.model), names: [decl.operations] }],
  ownerRole: decl.ownerRole,
  ...(decl.join !== undefined ? { join: decl.join } : {}),
  ...(decl.world !== undefined ? { world: specifier(dir, decl.world) } : {}),
  ...(decl.document !== undefined ? { document: specifier(dir, decl.document) } : {}),
  ...(client !== undefined ? { client } : {}),
  ...(decl.routes !== undefined ? { routes: specifier(dir, decl.routes) } : {}),
  ...(decl.door !== undefined ? { door: specifier(dir, decl.door) } : {}),
  ...(delegations ? { delegations: true } : {}),
  ...(offers ? { offers: true } : {}),
  ...(decl.refreshTokens ? { refreshTokens: true } : {}),
  ...(decl.signUp !== undefined ? { signUp: decl.signUp } : {}),
});

// The guard: this mapping renders Todo's checked-in entry exactly.
const checkedIn = readFileSync(join(here, decl.out), 'utf8');
const facts = FACT_PAIRS.find((f) => renderEntry({ ...configAt(join(here, dirname(decl.out)), f), supervisor: { app: slug, newScopesOnly: true } }) === checkedIn);
if (facts === undefined) {
  throw new Error(`vitest.supervised-broker.config.ts: Todo's declaration no longer renders ${decl.out}; run \`pnpm lint:entry\`, or map what changed`);
}

writeFileSync(join(out, 'worker.generated.ts'), renderEntry({ ...configAt(out, facts), supervisor: { app: slug, broker: true } }));
writeFileSync(
  join(out, 'test-worker.ts'),
  `// The rendered entry, the broker's control plane, and a probe on the scope supervisor. Never part of an upload.
import { DeliveryBrokerDO as Rendered, ScopeDO as RenderedScope } from './worker.generated.js';

export * from './worker.generated.js';
export { default } from './worker.generated.js';

/** The rendered broker supervisor, given a control plane's address the suite answers; the scopes get none. */
export class DeliveryBrokerDO extends Rendered {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, CONTROL_PLANE_URL: 'https://control-plane.todo-broker.test' } as never);
  }
}

/** The rendered scope supervisor on serve's vars, unchanged, with a probe of what its own env holds. */
export class ScopeDO extends RenderedScope {
  /** Which of the control plane's address, the platform credential and serve's marker the supervisor's env holds. */
  fixtureManagedConfig(): string[] {
    const held = (this as unknown as { env: Record<string, unknown> }).env;
    return ['CONTROL_PLANE_URL', 'PLATFORM_SECRET', 'SUBSTRAT_LOCAL_SERVE'].filter((k) => held[k] !== undefined);
  }
}
`,
);

// `substrat serve`'s config for both opt-ins, with the packaged broker it passes, then the additions the header names.
const served = localConfigFor(here, 'test-platform-secret', {}, await bundleScopeFacet(here), await bundleBrokerFacet(here));
const { assets: _assets, build: _build, vars, ...rest } = served as Record<string, unknown> & { vars: Record<string, string> };
// The entry above exports one scope class, so the second one Todo's own declaration adds is left out.
const SECOND = 'SupervisedScopeDO';
const { bindings } = rest.durable_objects as { bindings: { class_name: string }[] };
rest.durable_objects = { bindings: bindings.filter((b) => b.class_name !== SECOND) };
rest.migrations = (rest.migrations as { new_sqlite_classes?: string[] }[]).filter((m) => !m.new_sqlite_classes?.includes(SECOND));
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
    vars: { ...vars, SUBSTRAT_DELIVERY_HANDOFF: 'always', SUBSTRAT_VERSION_ID: '01JTESTSVPRVBR0KER000000AA' },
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
