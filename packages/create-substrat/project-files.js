/**
 * The generated project files — the configs a scaffold gets that are NOT in
 * `template/`, because they are computed rather than copied.
 *
 * Split out of `index.js` for one reason: `tools/template-sync.mjs` materializes
 * the template against the WORKSPACE (issue #878) and has to compile it under the
 * same configs a real scaffold gets. Two hand-kept copies of a tsconfig is the
 * drift class this repo has been bitten by repeatedly, so there is one copy and
 * both readers import it.
 *
 * The studio is the third reader: it serves these as part of its `template` reference, so a
 * generated project starts from the files a scaffold gets instead of writing its own.
 *
 * Dependency-free, like everything else in this package: the studio's worker bundles it.
 */

import { DEV_SERVERS } from './dev-servers.js';

// Substrat is 0.x, so these are caret ranges on the current minor — a caret on 0.x
// locks the minor, which is what makes a stale pin here a scaffold four minors behind
// rather than a scaffold that quietly upgrades.
//
// EMITTED, NOT EDITED. `pnpm lint:pins` writes this block from each package's own
// version and `--check` fails CI on drift; `version-packages` runs the write, so a
// bump and its pins land in the same PR. Hand-maintained, they went stale twice: once
// resolving nothing (`^0.3.37` after workorder moved to 0.4.x), and once resolving
// fine but freezing the template against packages nobody ships, which is worse — the
// scaffold's own tests stayed green while the surface moved underneath them.
//
// The runtime packages release together off one version line (the changesets `fixed`
// group), so one constant is right for all of them. `contracts` left that group so a
// kernel release stops republishing everything that only reads the vocabulary — it has
// its own line, and its own pin. Engines do NOT share a line either — each versions on
// its own, so one pin per engine, deliberately.
const SUBSTRAT = '^0.308.0';
const CONTRACTS = '^0.296.0';
const ENGINE_WORKORDER = '^0.15.0';
const ENGINE_INVOICING = '^0.13.2';
const BOUNDARY_LINT = '^0.11.0';
const DEV_ISSUER = '^0.18.12';
const ATTACHMENT_EXTRACTORS = '^0.2.169';
const MODEL_EMIT = '^0.41.7';
const CLI = '^0.113.0';

/**
 * The name the template is written for. `create-substrat` replaces it with the project's where a
 * file of the template carries it: the entitlement key, the generated entry's header and the
 * permission snapshot's heading. The emitters that write the template's generated files render
 * them for this name (`tools/entry-emit.mts`, `tools/permission-diff.mts`).
 */
export const TEMPLATE_NAME = 'bikeshop';

/**
 * The templates `npm create substrat` writes (#4590): the default sample app, and `--template blank`,
 * an app with no sample and no engine. Each names the directory its own files are in, under this
 * package, and the name its files are written for, which the scaffold replaces with the project's.
 * The blank one is an overlay: everything in `template/` it does not replace (the instruction layer,
 * the editor configs, `BLANK_SHARED`) is the sample's, so there is one copy of each. Every tool that
 * reads the template reads this list and loops over it, so a check cannot cover one and forget the other.
 */
export const TEMPLATES = {
  sample: { dir: 'template', name: TEMPLATE_NAME },
  blank: { dir: 'template-blank', name: 'blankapp' },
};

/** What the blank template keeps of the sample's `src`-adjacent files: the wiring of the 50-byte pattern limit. */
export const BLANK_SHARED = ['test/setup.ts', 'test/sql-limits.test.ts'];

/**
 * What the blank template takes out of the sample's, besides `src` and `test`: the sample's emitted
 * model and permission snapshot (the blank has its own) and its concept, which describes the shop.
 */
export const BLANK_REPLACES = ['src', 'test', 'spec', 'model.json', 'PERMISSIONS.md'];

/**
 * The template's PERMISSIONS.md for a project called `name`. `renderPermissionsMd` (D-76) puts the
 * package name in the heading and nowhere else, and decides the regenerate line by whether the name
 * is `@substrat-run/`'s, which neither name is, so swapping the heading gives the bytes the
 * project's own `substrat surface` renders. Refuses a snapshot without the heading rather than
 * shipping one the project's first push is refused on.
 */
export function permissionsMdFor(templateMd, name, templateName = TEMPLATE_NAME) {
  // The line, whatever ends it: a Windows checkout of this repository holds the template with CRLF,
  // which the file keeps (`substrat surface --check` reads CRLF as LF).
  const heading = new RegExp(`^# Permission snapshot — ${templateName}(?=\\r?$)`, 'gm');
  if ((templateMd.match(heading) ?? []).length !== 1) {
    throw new Error(`the template's PERMISSIONS.md has no single "# Permission snapshot — ${templateName}" heading`);
  }
  return templateMd.replace(heading, () => `# Permission snapshot — ${name}`);
}

export const TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: 'ES2022',
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      lib: ['ES2022'],
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      noEmit: true,
      types: ['node'],
    },
    include: ['src', 'test'],
    // The generated worker entry and the routes module typed against it compile
    // against workers-types under their own config (tsconfig.worker.json) — the node
    // config must not see them. `src/routes.ts` is deliberately NOT excluded: the
    // shared routes must typecheck under both, which is what keeps them host-agnostic.
    exclude: ['src/worker.generated.ts', 'src/entry-routes.ts', 'src/door.ts'],
  },
  null,
  2,
)}\n`;

export const VITEST_CONFIG = `import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // The 50-byte LIKE/GLOB pattern limit a Durable Object enforces (#1770) — on by
    // default, so a scaffolded project's own suite sees what production sees.
    setupFiles: ['./test/setup.ts'],
  },
});
`;

/**
 * The test runner a scaffold installs. Here rather than inline in `index.js`'s `packageJson()`
 * so `tools/template-sync.mjs` can hold it to the vitest the workspace runs the template on
 * (#2129): `packages/template-check` tests the template on the catalog's vitest, and a scaffold
 * on a different major is a project nothing on a PR has ever run.
 */
export const TEST_RUNNER = { vitest: '^5.0.0', '@vitest/ui': '^5.0.0' };

/**
 * The pnpm a scaffold installs with: the one the platform's build runs, which is this workspace's
 * own (`tools/template-sync.mjs` holds the two together). With no pin a project took whatever pnpm
 * was installed, and pnpm 11 refuses one: it stops on better-sqlite3's ignored build, and holds
 * back any release younger than its minimum age, which every fresh `@substrat-run` release is.
 */
export const PACKAGE_MANAGER = 'pnpm@10.10.0';

/**
 * The package.json of a new project. `template` is `sample` (the default) or `blank`: the blank
 * one declares its one operation bag and its owner role, and depends on no engine.
 */
export function packageJson(name, template = 'sample') {
  const blank = template === 'blank';
  return `${JSON.stringify(
    {
      name,
      version: '0.0.0',
      private: true,
      type: 'module',
      packageManager: PACKAGE_MANAGER,
      // What `substrat push` reads: the permission surface (the registry the
      // promotion checkpoint diffs) and the runtime needs the deploy config is
      // derived from — you never author wrangler config (src/worker.generated.ts is
      // the entry; ScopeDO is the store it exports). Also the client-neutral home of
      // the dev topology `.claude/launch.json` is emitted from — see
      // dev-servers.js for why the port is read from the code and never declared.
      substrat: {
        permissions: 'src/provision.ts',
        // The worker entry, generated from these declarations (D-76): `substrat entry`
        // writes src/worker.generated.ts with the @substrat-run/model-emit pinned below,
        // and `substrat entry --check` says whether it is current. Re-emit after changing
        // anything here; an operation added to one of these bags needs no re-emit.
        entry: {
          out: 'src/worker.generated.ts',
          model: 'src/operations.ts',
          operations: blank ? ['blankAppOperations'] : ['bikeShopOperations', 'bikeShopEngineRoutes', 'bikeShopInvoicingRoutes'],
          ownerRole: blank ? 'owner' : 'workshop-admin',
          world: 'src/world.ts',
          ...(blank ? {} : { attachments: true }),
          routes: 'src/entry-routes.ts',
          // `/api/me` tells signed out from signed in without access (src/door.ts).
          door: 'src/door.ts',
        },
        runtimeNeeds: {
          entry: 'src/worker.generated.ts',
          stores: [
            { binding: 'SCOPE', class: 'ScopeDO' },
            // The scope-local sweep singleton — the deployment's own timer (#461).
            { binding: 'SWEEPER', class: 'SweeperDO' },
            // The tenant's identity directory: who is bound to what, the owner seat,
            // and the settings the platform delivers (/internal/configure). One DO per
            // tenant, rows per scope.
            { binding: 'AUTH', class: 'IdentityDO' },
          ],
        },
        // No envSpec copy here (#1206): the declared per-instance settings live in
        // src/manifest.ts (`SHOP_ENV`), re-exported as `envSpec` from the permissions
        // entry — `substrat push` reads them off that same import. The dashboard
        // renders its Settings form from what the push uploads.
        devServers: DEV_SERVERS,
      },
      scripts: {
        // Two processes: the local OIDC issuer you sign in at, and the generated entry
        // (src/worker.generated.ts) run in workerd by `substrat serve`, as the platform runs it:
        // one scope provisioned, the sample world (src/world.ts) seated, sign-in at that issuer,
        // mail written to .data/outbox. `PORT` moves the API (8891), `ISSUER_PORT` the issuer (8879).
        dev: 'concurrently -n issuer,api -c magenta,blue "pnpm run issuer" "pnpm run server"',
        issuer: 'substrat-dev-issuer --personas src/personas.ts',
        server: 'substrat serve',
        test: 'vitest run',
        // The live test dashboard: the `tests` entry of .claude/launch.json, opened at the
        // tokenised URL vitest prints. `--watch` is explicit, since vitest runs once and exits without a TTY.
        'test:ui': 'vitest --watch --ui --open=false -c vitest.ui.config.ts',
        typecheck: 'tsc --noEmit && tsc -p tsconfig.worker.json --noEmit',
        'lint:boundaries': 'substrat-boundary-lint',
      },
      dependencies: {
        '@substrat-run/kernel': SUBSTRAT,
        '@substrat-run/contracts': CONTRACTS,
        '@substrat-run/adapter-sqlite': SUBSTRAT,
        '@substrat-run/adapter-cloudflare': SUBSTRAT,
        '@substrat-run/vertical-host': SUBSTRAT,
        // The generated entry imports the extractors whatever the app declares (model-emit writes it
        // unconditionally), so the blank depends on them too; it composes no engine.
        '@substrat-run/attachment-extractors': ATTACHMENT_EXTRACTORS,
        ...(blank
          ? {}
          : {
              '@substrat-run/engine-workorder': ENGINE_WORKORDER,
              '@substrat-run/engine-invoicing': ENGINE_INVOICING,
            }),
        hono: '^4.6.0',
        'better-sqlite3': '^13.0.3',
      },
      devDependencies: {
        '@substrat-run/boundary-lint': BOUNDARY_LINT,
        // `substrat serve` (the `server` script), `substrat entry` and `substrat push`, at the
        // version this template was released with.
        '@substrat-run/cli': CLI,
        // What `substrat entry` renders src/worker.generated.ts with: the vertical's own
        // version, so the entry changes when this pin does and never with the CLI.
        '@substrat-run/model-emit': MODEL_EMIT,
        // The local OIDC issuer `pnpm dev` signs you in at. A devDependency on
        // purpose: it is never imported by anything the worker bundles.
        '@substrat-run/dev-issuer': DEV_ISSUER,
        // What `substrat push` builds the Worker with. The CLI runs the project's own
        // wrangler and never downloads one, so a push builds with the version pinned here.
        wrangler: '^4.151.0',
        // Major 5, because wrangler 4.151+ peers on it: with 4 here, `npm install` of a new
        // project stops on ERESOLVE. The template compiles against 5 (checked by installing a
        // scaffold from npm); the workspace catalog, which template-check reads, is still on 4.
        '@cloudflare/workers-types': '^5.20261023.1',
        '@types/better-sqlite3': '^9.6.0',
        '@types/node': '^22.0.0',
        concurrently: '^9.0.0',
        tsx: '^4.19.0',
        typescript: '^5.6.0',
        ...TEST_RUNNER,
      },
      // Do NOT add `zod` here — import `z` from `@substrat-run/contracts` (AGENTS.md, rule 10).
      // better-sqlite3 >=13 ships prebuilt binaries for every supported platform, so its build
      // stays ignored and needs no allowlist entry: pnpm 10 names it as ignored, and it loads.
    },
    null,
    2,
  )}\n`;
}
