#!/usr/bin/env node
/**
 * The template's workspace call site (#878) — materialize `create-substrat`'s
 * template into a workspace member so a compiler finally sees it.
 *
 * ## The gap this closes
 *
 * `packages/create-substrat/template` is a call site of every engine surface it
 * imports, and it was the one call site nothing in the repo compiled. So a
 * non-additive engine change could be correct, reviewed, merged and released and
 * still reach `npm create substrat` broken, with nothing red until after publish.
 * It happened: #811/#855 moved `listOrders(ctx, status?)` to
 * `listOrders(ctx, page)`, `lint:pins` advanced the template's pins in the same
 * Version-packages PR, and `create-substrat@0.7.1` shipped a scaffold that failed
 * ALL THREE gates it ships with — 4 of 9 scenario tests, 2 type errors, 1 boundary
 * violation. #874 fixed that instance; this is the check that makes it the last one.
 *
 * ## Why this is NOT `lint:scaffold` (#797) a second time
 *
 * They ask different questions and only one of them can run on a PR:
 *
 *   scaffold.yml   packages from the REGISTRY   "does a real npm install work?"
 *                                               post-release only, and correctly so
 *   this           packages from the WORKSPACE  "does the template's source still
 *                                               match the surface we are about to
 *                                               ship?"  every PR
 *
 * Between a merge that adds a surface and the release that publishes it, the
 * template legitimately runs AHEAD of npm — #812 put `ctx.now()` in the template
 * while the pins still said `^0.83.0`. That is why scaffold-check has no
 * `pull_request` trigger, and it is exactly the state this check is happy in: it
 * compiles against the code the PR actually changes, which is the point. #811 would
 * have gone red in its own PR, beside the eleven other call sites it fixed.
 *
 * ## Why the files are COPIED
 *
 * `packages/create-substrat/template` stays a non-member, deliberately (#797): its
 * job is to prove an npm install with no workspace links, and a member resolves
 * `@substrat-run/*` to the workspace — the failure mode we just had, in a new
 * costume. So the sources are copied into `packages/template-check`, which owns the
 * links instead. TypeScript resolves modules from the importing FILE's directory, so
 * a symlink or an `include` pointing at the template would resolve nothing; the copy
 * is what puts the code somewhere the workspace graph reaches.
 *
 * The copy is generated, gitignored and rewritten on every run — never edited. It
 * carries the `.generated` marks in spirit and not in filename (CLAUDE.md), because
 * the filenames must stay identical to the template's for the tsconfigs to apply.
 *
 * ## What it compiles it WITH
 *
 * The tsconfigs are the real ones: `tsconfig.worker.json` is copied verbatim from
 * the template, and `tsconfig.json` / `vitest.config.ts` come from
 * `create-substrat/project-files.js` — the same module `index.js` writes a scaffold
 * from, so the two cannot drift.
 *
 * One honest difference: the member builds on the workspace's TypeScript, while a
 * scaffold pins `^5.6.0`. Compiler-version compatibility is scaffold.yml's question,
 * against the real installed toolchain; this one is about the SURFACE.
 *
 * The builder studio's project shape is materialized beside it, in `builder/`: the template's
 * sources with the node dev server a build keeps (`apps/builder/project/src/server.ts`), compiled
 * by the member's typecheck as a third program. A build's worker entry is generated like the
 * template's (#3591), so the template's own worker program is the one that compiles it.
 *
 *   node tools/template-sync.mjs      materialize (idempotent; run by the member's
 *                                     own typecheck/test scripts and by boundary-lint)
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BLANK_SHARED, PACKAGE_MANAGER, TEMPLATES, packageJson, TEST_RUNNER, TSCONFIG, VITEST_CONFIG } from '../packages/create-substrat/project-files.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = join(ROOT, 'packages', 'create-substrat', TEMPLATES.sample.dir);
const TEMPLATE_BLANK = join(ROOT, 'packages', 'create-substrat', TEMPLATES.blank.dir);
export const CHECK_DIR = join(ROOT, 'packages', 'template-check');
/** The blank template (`--template blank`, #4590), materialized beside the sample as a third program of the same member. */
export const BLANK_DIR = join(CHECK_DIR, 'blank');

/**
 * Every template `npm create substrat` writes, as the tools that read one see it: where its files
 * are in the repository (`outDir`, where a re-emitted artifact is written back), where the
 * materialized copy is that `@substrat-run/*` resolves from (`dir`), the name its files are written
 * for, and the kind `packageJson(name, kind)` is called with. A tool that reads the template reads
 * this list and loops, so it cannot cover the sample and forget the blank. Syncs both first.
 */
export function templates() {
  syncTemplate();
  return TEMPLATE_LIST;
}

/**
 * The same list without materializing anything, for a tool that only reads the templates' own files.
 * `engines` is whether the template composes a published engine: the layer rules hold each to what
 * it says (a template that says it has none and imports one is refused, and the reverse).
 */
export const TEMPLATE_LIST = Object.entries(TEMPLATES).map(([id, { dir, name }]) => {
  // What a template adds to its `TEMPLATES` entry here: where it is materialized and whether it composes
  // engines. A template added to `TEMPLATES` with no row here fails at load, so it is never silently unchecked.
  const here = { sample: { dir: CHECK_DIR, engines: true }, blank: { dir: BLANK_DIR, engines: false } }[id];
  if (!here) throw new Error(`template-sync: the template '${id}' is in TEMPLATES (create-substrat/project-files.js) but is not materialized here`);
  return { id, kind: id, engines: here.engines, dir: here.dir, outDir: join(ROOT, 'packages', 'create-substrat', dir), rel: `packages/create-substrat/${dir}`, name };
});
// A list that is empty would leave every tool that loops over it checking nothing and saying nothing.
if (TEMPLATE_LIST.length === 0) throw new Error('template-sync: TEMPLATE_LIST is empty, so no tool would check a template');
/**
 * The builder studio's project shape: the template's sources with the node dev server a build
 * keeps where a scaffold runs `substrat serve` (`apps/builder/project/README.md`). Compiled here
 * against the same workspace links, from `packages/template-check/builder`, so the server the
 * builder serves is not one the compiler never sees.
 */
const BUILDER_PROJECT = join(ROOT, 'apps', 'builder', 'project');
export const BUILDER_DIR = join(CHECK_DIR, 'builder');

/** The generated banner every materialized file is preceded by in the reader's mind. */
const NOTE = `# GENERATED by tools/template-sync.mjs from packages/create-substrat/template
# Do not edit — this directory is rewritten on every run and gitignored. Edit the
# template instead. See the header of tools/template-sync.mjs for why it is a copy.
`;

export function syncTemplate() {
  if (!existsSync(join(TEMPLATE, 'src'))) {
    process.stderr.write('template-sync: packages/create-substrat/template/src is missing\n');
    process.exit(2);
  }

  // A copy that already holds exactly what the lines below would write is left alone. Many gates
  // call this, and CI's `checks` job runs them side by side (tools/ci-parallel.mjs): a rewrite
  // removes the directory another gate is reading. Exactly means the same files with the same
  // bytes and nothing else under the directories rewritten, so a file deleted from the template
  // still takes the rewrite that removes it here.
  if (upToDate()) {
    assertSameTestRunner();
    assertSamePackageManager();
    return CHECK_DIR;
  }

  mkdirSync(CHECK_DIR, { recursive: true });

  // Rewritten wholesale, so a file DELETED from the template does not linger here
  // and keep compiling — a stale copy that passes is the failure this exists to stop.
  for (const dir of ['src', 'test']) {
    rmSync(join(CHECK_DIR, dir), { recursive: true, force: true });
    cpSync(join(TEMPLATE, dir), join(CHECK_DIR, dir), { recursive: true });
  }

  // The worker config is a real file in the template; the other two are generated
  // for a scaffold, so they come from the module that generates them.
  cpSync(join(TEMPLATE, 'tsconfig.worker.json'), join(CHECK_DIR, 'tsconfig.worker.json'));
  writeFileSync(join(CHECK_DIR, 'tsconfig.json'), TSCONFIG);
  writeFileSync(join(CHECK_DIR, 'vitest.config.ts'), VITEST_CONFIG);
  writeFileSync(join(CHECK_DIR, 'GENERATED.md'), NOTE);

  rmSync(BUILDER_DIR, { recursive: true, force: true });
  cpSync(join(TEMPLATE, 'src'), join(BUILDER_DIR, 'src'), { recursive: true });
  cpSync(join(BUILDER_PROJECT, 'src'), join(BUILDER_DIR, 'src'), { recursive: true });
  // The build's node program: its sources with the node dev server a scaffold no longer has
  // (`src/server.ts`, #3378), less the worker entry and what is typed against it, as a scaffold's.
  writeFileSync(join(BUILDER_DIR, 'tsconfig.json'), builderTsconfig());

  // The blank template: its own sources and tests, the sample's pattern-limit wiring it shares, and the
  // same three configs, compiled and tested as a program of its own.
  rmSync(BLANK_DIR, { recursive: true, force: true });
  for (const [file, bytes] of blankFiles()) {
    mkdirSync(dirname(join(BLANK_DIR, file)), { recursive: true });
    writeFileSync(join(BLANK_DIR, file), bytes);
  }
  assertSameTestRunner();
  assertSamePackageManager();

  return CHECK_DIR;
}

/** What the blank template is made of, by its path in the materialized copy. */
function blankFiles() {
  const files = new Map([
    ...filesUnder(join(TEMPLATE_BLANK, 'src'), 'src/'),
    ...filesUnder(join(TEMPLATE_BLANK, 'test'), 'test/'),
    ['tsconfig.worker.json', readFileSync(join(TEMPLATE, 'tsconfig.worker.json'))],
    ['tsconfig.json', Buffer.from(TSCONFIG)],
    ['vitest.config.ts', Buffer.from(VITEST_CONFIG)],
    // What the layer rules read to find the vertical, as a scaffold's own is: the one `create-substrat` writes.
    ['package.json', Buffer.from(packageJson(TEMPLATES.blank.name, 'blank'))],
  ]);
  for (const file of BLANK_SHARED) files.set(file, readFileSync(join(TEMPLATE, file)));
  return files;
}

function builderTsconfig() {
  const node = JSON.parse(TSCONFIG);
  node.include = ['src'];
  return `${JSON.stringify(node, null, 2)}\n`;
}

/** Every file under `dir`, keyed by its path below it with `prefix` in front. */
function filesUnder(dir, prefix, out = new Map()) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(path, `${prefix}${entry.name}/`, out);
    else out.set(`${prefix}${entry.name}`, readFileSync(path));
  }
  return out;
}

/** Does the copy hold exactly what `syncTemplate` writes, under every directory it rewrites? */
function upToDate() {
  const want = new Map([
    ...filesUnder(join(TEMPLATE, 'src'), 'src/'),
    ...filesUnder(join(TEMPLATE, 'test'), 'test/'),
    ...filesUnder(join(TEMPLATE, 'src'), 'builder/src/'),
    ...filesUnder(join(BUILDER_PROJECT, 'src'), 'builder/src/'),
    ['tsconfig.worker.json', readFileSync(join(TEMPLATE, 'tsconfig.worker.json'))],
    ['tsconfig.json', Buffer.from(TSCONFIG)],
    ['vitest.config.ts', Buffer.from(VITEST_CONFIG)],
    ['GENERATED.md', Buffer.from(NOTE)],
    ['builder/tsconfig.json', Buffer.from(builderTsconfig())],
  ]);
  const have = new Map([
    ...filesUnder(join(CHECK_DIR, 'src'), 'src/'),
    ...filesUnder(join(CHECK_DIR, 'test'), 'test/'),
    ...filesUnder(BUILDER_DIR, 'builder/'),
  ]);
  for (const file of ['tsconfig.worker.json', 'tsconfig.json', 'vitest.config.ts', 'GENERATED.md']) {
    const path = join(CHECK_DIR, file);
    if (existsSync(path)) have.set(file, readFileSync(path));
  }
  for (const [file, bytes] of blankFiles()) want.set(`blank/${file}`, bytes);
  for (const [file, bytes] of filesUnder(BLANK_DIR, 'blank/')) have.set(file, bytes);
  if (have.size !== want.size) return false;
  for (const [file, bytes] of want) if (!have.get(file)?.equals(bytes)) return false;
  return true;
}

/**
 * The template is tested here on the workspace's vitest, so a scaffold must install the same
 * major, or this check passes a project no `npm create substrat` user gets (#2129: the
 * scaffold sat on vitest 3, and its tinypool advisory, after the workspace moved to 5).
 */
function assertSameTestRunner() {
  const require = createRequire(join(CHECK_DIR, 'package.json'));
  const installed = JSON.parse(readFileSync(require.resolve('vitest/package.json'), 'utf8')).version;
  const major = (version) => /\d+/.exec(version)?.[0];
  // `@vitest/ui` peers vitest's exact version, so every entry answers to the installed vitest.
  for (const [name, range] of Object.entries(TEST_RUNNER)) {
    if (major(range) !== major(installed)) {
      process.stderr.write(
        `template-sync: a scaffold installs ${name} ${range}, but the template is tested here on vitest ` +
          `${installed}. Move TEST_RUNNER in packages/create-substrat/project-files.js with the catalog.\n`,
      );
      process.exit(1);
    }
  }
}

/** The platform builds a pushed project with this workspace's pnpm, so a scaffold pins the same one. */
function assertSamePackageManager() {
  const workspace = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).packageManager;
  if (PACKAGE_MANAGER !== workspace) {
    process.stderr.write(
      `template-sync: a scaffold pins ${PACKAGE_MANAGER}, but this workspace, which the platform builds with, ` +
        `pins ${workspace}. Move PACKAGE_MANAGER in packages/create-substrat/project-files.js with it.\n`,
    );
    process.exit(1);
  }
}

if (resolve(process.argv[1] ?? '') === resolve(fileURLToPath(import.meta.url))) {
  syncTemplate();
}
