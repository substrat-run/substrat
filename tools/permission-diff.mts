/**
 * The permission-diff human checkpoint (CLAUDE.md), made mechanical.
 *
 * Renders each demo vertical's permission surface — key → description → which
 * roles hold it — into a checked-in `demos/<name>/PERMISSIONS.md`. CI re-emits
 * with `--check` and fails on drift, so an agent that widens a role must show it
 * in the PR diff rather than in a console nobody opens.
 *
 * It reads the SAME objects the running host does: each vertical exports
 * `MODULES` (what `buildHost` registers) and `ROLES` (what `seed` defines), so
 * the artifact cannot drift from what is actually enforced. That is
 * `tools/boundary-lint.mjs`'s principle — the repo checks itself with the code
 * it ships — applied to permissions.
 *
 * Nothing here boots a host. Roles are tenant-agnostic constants and manifests
 * are exported consts, so the whole artifact is a pure function of code. That is
 * also why it is deterministic: no ULID, timestamp, or path can reach the output
 * because none is ever read.
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift (the checkpoint firing),
 * 2 = the tool could not do its job. A checkpoint that checked nothing must never
 * print a green light.
 *
 * `--root <dir>` targets ONE project instead of the sweep (#628). A vertical the
 * builder studio generates lives under `.builder/projects/*` — its own repo, not
 * a member of `demos/` or `apps/` — so the sweep never sees it, and the studio's
 * standalone permission gate was declared-and-skipped rather than run. Same
 * discovery (`substrat.permissions` in package.json), same render, same
 * string-equality drift check, same 0/1/2: the only difference is where the tool
 * looks. Deliberately mirrors `boundary-lint --root`, which solved the same
 * monorepo-sweep-versus-one-project problem first.
 *
 * **The render is `renderPermissionsMd` in `@substrat-run/model-emit`** (D-76, #3623), so an app
 * can pin it and the platform's build can re-emit with the version the app pins. This tool keeps
 * the discovery, the export-schema check and the 0/1/2. The sweep renders with this checkout's
 * model-emit source. `--root` renders with the model-emit the project itself resolves, when that
 * is a copy other than this checkout's and it has the renderer: the builder studio runs this tool
 * from its image, and a project pinned to an older renderer must get the bytes its release build
 * will re-emit, or every turn would rewrite a file the build then refuses.
 *
 * The sweep includes the scaffold template (#3623): D-76 refuses a release whose source declares
 * a permission surface and whose revision carries no `PERMISSIONS.md`, so a scaffold ships one.
 * The template has no package.json of its own and is no workspace member, so — as for
 * `lint:entry` — its modules load from the copy `template-sync` materializes into
 * `packages/template-check`, the snapshot is written back into the template, and it is rendered
 * for the package name `bikeshop`, which `create-substrat` replaces with the project's in the
 * heading, the one line the name reaches.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot, toPosix } from './repo-path.mjs';
import { declaredOwnerGrants } from './reserved-keys.mts';
import { PermissionsEmitError, renderPermissionsMd, type PermissionsInput } from '../packages/model-emit/src/permissions-md.ts';
import { packageJson, TEMPLATE_NAME } from '../packages/create-substrat/project-files.js';
import { syncTemplate } from './template-sync.mjs';

/** The part of the surface this tool reads itself: the exported events, for the model.json check. */
interface VerticalModule {
  permissions?: { modules?: { manifest: { events?: { exports?: { type: string; schemaVersion: number }[] } } }[] };
}

const root = repoRoot(import.meta.url);
const argv = process.argv.slice(2);
const check = argv.includes('--check');

/** Exit 2: the tool cannot do its job. Always names the remedy. */
function cannot(message: string): never {
  console.error(`permission-diff: ${message}\n`);
  process.exit(2);
}

const rootFlag = argv.indexOf('--root');
const rootArg = rootFlag >= 0 ? argv[rootFlag + 1] : undefined;
if (rootFlag >= 0 && (!rootArg || rootArg.startsWith('--'))) {
  cannot(`--root needs a directory.\n  Usage: permission-diff [--root <dir>] [--check]`);
}
/** Absolute path of the one project to render, or undefined for the demos/+apps/ sweep. */
const projectDir = rootArg === undefined ? undefined : resolve(rootArg);

/** The command to rerun THIS invocation, for the diagnostics below. */
const rerun =
  rootArg === undefined
    ? 'pnpm lint:permissions'
    : `pnpm exec tsx tools/permission-diff.mts --root ${rootArg}`;

type Render = (input: PermissionsInput) => string;

/** This checkout's model-emit package directory, by real path. */
const ownModelEmit = realpathSync(join(root, 'packages/model-emit'));

/**
 * The renderer for a `--root` project: its own pinned model-emit when that resolves to a copy other
 * than this checkout's and exports the renderer, else this checkout's. Never a guess: a pinned copy
 * that resolves and fails to load is the tool unable to do its job.
 */
async function rendererFor(dir: string): Promise<{ render: Render; from: string }> {
  let resolved: string;
  try {
    resolved = createRequire(join(dir, 'package.json')).resolve('@substrat-run/model-emit');
  } catch {
    return { render: renderPermissionsMd, from: 'this checkout' };
  }
  let pkgDir = dirname(resolved);
  while (!existsSync(join(pkgDir, 'package.json')) && dirname(pkgDir) !== pkgDir) pkgDir = dirname(pkgDir);
  const real = realpathSync(pkgDir);
  if (real === ownModelEmit || real.startsWith(`${ownModelEmit}${sep}`)) return { render: renderPermissionsMd, from: 'this checkout' };
  let mod: { renderPermissionsMd?: Render };
  try {
    mod = (await import(pathToFileURL(resolved).href)) as typeof mod;
  } catch (e) {
    cannot(`the project's @substrat-run/model-emit (${toPosix(real)}) could not be imported — ${(e as Error).message}`);
  }
  if (typeof mod.renderPermissionsMd !== 'function') return { render: renderPermissionsMd, from: 'this checkout' };
  const version = (JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')) as { version?: string }).version;
  return { render: mod.renderPermissionsMd, from: `the project's @substrat-run/model-emit ${version ?? ''}`.trim() };
}

// Verticals live in demos/ (demo verticals) AND apps/ (real platform verticals —
// e.g. apps/dashboard, the platform vertical). A vertical declares WHERE its permission
// surface lives via package.json `substrat.permissions` — a path to the module exporting a
// `definePermissions(...)` result. Discovery keys off that declared pointer, not a magic
// `src/seed.ts` re-export, so the location is a code fact rather than a naming convention.
interface Vertical {
  rel: string;
  dir: string;
  entry: string;
  pkg: string | undefined;
  /** package.json `substrat.ownerGrants`, the string members of it (#2430). */
  ownerGrants: string[];
  /** Where PERMISSIONS.md is written and compared, when not `dir`: the scaffold template's. */
  outDir?: string;
}

/** The declared entry of one project directory, or `undefined` when it declares none. */
function declaredEntry(dir: string, rel: string): Vertical | undefined {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(pkgPath, 'utf8'));
  } catch (e) {
    // Not exit 1: an unreadable package.json is the tool unable to do its job, and
    // exit 1 in this convention means "the artifact is out of date" — a caller told
    // that regenerates and commits, which fixes nothing.
    cannot(`${rel}/package.json is not valid JSON: ${(e as Error).message}`);
  }
  // `null` and `[]` parse fine and are not package objects; reading `.substrat` off
  // `null` would throw a TypeError past `cannot` and exit 1 — the same lie again.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    cannot(`${rel}/package.json is valid JSON but not an object.`);
  }
  const pkgJson = parsed as { name?: string; substrat?: { permissions?: string; ownerGrants?: unknown } };
  const entry = pkgJson.substrat?.permissions;
  if (entry === undefined || entry === null) return undefined;
  // Declared-but-not-a-path is a broken declaration, not an absent one. `join(dir,
  // {})` would throw a TypeError past `cannot` and exit 1 — "the artifact is out of
  // date" — which sends the caller to regenerate something that cannot be read.
  if (typeof entry !== 'string' || entry.trim() === '') {
    cannot(
      `${rel} declares \`substrat.permissions\` as ${JSON.stringify(entry)}, not a path.\n` +
        `  Remedy: point it at the module that exports \`definePermissions(...)\`, e.g.\n` +
        `  \`"substrat": { "permissions": "src/provision.ts" }\`. See demos/todo.`,
    );
  }
  // #2430: an owner grant is a person's grant, so a list this cannot read is refused, never read as none.
  const ownerGrants = declaredOwnerGrants(pkgJson.substrat?.ownerGrants);
  if ('problem' in ownerGrants) cannot(`${rel}/package.json ${ownerGrants.problem}.`);
  return { rel, dir, entry, pkg: pkgJson.name, ownerGrants: ownerGrants.grants };
}

const verticals: Vertical[] = [];
if (projectDir !== undefined) {
  // `--root`: exactly one project, named by the path the caller gave. No sweep, so
  // there is no "skipped silently" hazard to guard — the caller asked for THIS one,
  // and every way it cannot be rendered is an exit 2 below.
  const rel = rootArg!;
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) {
    cannot(`--root ${rel} is not a directory.`);
  }
  const one = declaredEntry(projectDir, rel);
  if (!one) {
    cannot(
      `${rel} declares no \`substrat.permissions\` in package.json.\n` +
        `  Rendering nothing and exiting 0 would be a green light over a permission surface\n` +
        `  nobody reviewed.\n` +
        `  Remedy: add \`"substrat": { "permissions": "src/provision.ts" }\` pointing at the\n` +
        `  module that exports \`definePermissions(...)\`. See demos/todo.`,
    );
  }
  verticals.push(one);
} else {
  // Verticals live in demos/ (demo verticals) AND apps/ (real platform verticals —
  // e.g. apps/dashboard, the platform vertical). A vertical declares WHERE its permission
  // surface lives via package.json `substrat.permissions` — a path to the module exporting a
  // `definePermissions(...)` result. Discovery keys off that declared pointer, not a magic
  // `src/seed.ts` re-export, so the location is a code fact rather than a naming convention.
  for (const group of ['demos', 'apps']) {
    const groupDir = join(root, group);
    let entries: string[];
    try {
      entries = readdirSync(groupDir);
    } catch {
      continue;
    }
    for (const n of entries) {
      const dir = join(groupDir, n);
      if (!statSync(dir).isDirectory()) continue;
      const one = declaredEntry(dir, `${group}/${n}`);
      if (!one) {
        // A package that looks like a vertical (has a seed) but declares no permissions entry
        // would vanish from the checkpoint — worse than no checkpoint. Fail loudly, don't skip.
        if (existsSync(join(dir, 'src/seed.ts'))) {
          cannot(
            `${group}/${n} looks like a vertical (has src/seed.ts) but declares no\n` +
              `  \`substrat.permissions\` in package.json — it would be skipped and CI would go\n` +
              `  green over a permission surface nobody reviewed.\n` +
              `  Remedy: add \`"substrat": { "permissions": "src/provision.ts" }\` pointing at the\n` +
              `  module that exports \`definePermissions(...)\`. See demos/todo.`,
          );
        }
        continue;
      }
      verticals.push(one);
    }
  }
  verticals.sort((a, b) => a.rel.localeCompare(b.rel));

  if (verticals.length === 0) cannot(`no package under demos/ or apps/ declares substrat.permissions.`);

  // The scaffold template, read from the package.json `create-substrat` writes for it.
  const template = 'packages/create-substrat/template';
  const pkgJson = JSON.parse(packageJson(TEMPLATE_NAME)) as { name: string; substrat: { permissions: string } };
  verticals.push({ rel: template, dir: syncTemplate(), outDir: join(root, template), entry: pkgJson.substrat.permissions, pkg: pkgJson.name, ownerGrants: [] });
}

const drifted: string[] = [];
for (const { rel, dir, entry, pkg, ownerGrants, outDir = dir } of verticals) {
  const mod = (await import(pathToFileURL(join(dir, entry)).href)) as VerticalModule;
  const { render, from } = projectDir === undefined ? { render: renderPermissionsMd, from: 'this checkout' } : await rendererFor(dir);
  let content: string;
  try {
    content = render({ pkg, entry, permissions: mod.permissions, ownerGrants, name: rel });
  } catch (e) {
    // Only the renderer's own refusal is a message for the author; anything else is a fault.
    if (e instanceof PermissionsEmitError || (e as Error)?.name === 'PermissionsEmitError') cannot((e as Error).message);
    throw e;
  }
  if (projectDir !== undefined && from !== 'this checkout') console.log(`permission-diff: rendered with ${from}`);

  // D-22 for exported events (#1705 PR 3): an export's payload is a contract with another
  // vertical's deployed code, and `lint:export-schemas` can only compare the payload schemas
  // `model.json` carries. So every exported (type, schemaVersion) must be IN it. Without this, a
  // vertical that exports and never emits the schema would pass the classifier by carrying
  // nothing to classify. Refused in emit mode too: rendering over it would not fix it. The
  // artifact is read as checked in, and `lint:model --check` holds it to the declaration.
  const exported = (mod.permissions?.modules ?? []).flatMap((m) => m.manifest.events?.exports ?? []);
  if (exported.length > 0) {
    const modelPath = join(outDir, 'model.json');
    let modelExports: Record<string, { schemaVersion?: number }> = {};
    if (existsSync(modelPath)) {
      try {
        modelExports = (JSON.parse(readFileSync(modelPath, 'utf8')) as { exports?: typeof modelExports }).exports ?? {};
      } catch (e) {
        cannot(`${rel}/model.json is not valid JSON: ${(e as Error).message}`);
      }
    }
    const missing = exported.filter((e) => modelExports[e.type]?.schemaVersion !== e.schemaVersion);
    if (missing.length > 0) {
      cannot(
        `${rel} exports event type(s) whose payload schema its model.json does not carry:\n` +
          missing.map((e) => `  ${e.type} v${e.schemaVersion}`).join('\n') +
          `\n  Another vertical parses these payloads, and the breaking-change rule (lint:export-schemas)\n` +
          `  can only judge a schema the model carries. Remedy: pass the exports to the model,\n` +
          `  \`emitModel(entities, { exports: exportedEventSchemasOf(ops, eventsExportedBy(ops, {...})) })\`,\n` +
          `  then run \`pnpm lint:model\`.`,
      );
    }
  }

  // The human snapshot (PERMISSIONS.md) is the one checked-in artifact — the review surface for
  // the permission checkpoint. The machine-readable registry is no longer committed (D-41):
  // `substrat push` derives it from the same `permissions` entry via `buildPermissionRegistry`,
  // so there is no generated JSON in git to keep in sync.
  const path = join(outDir, 'PERMISSIONS.md');
  // Repo-relative in the sweep; relative to where the caller stands in `--root`
  // mode, where the project is not under this repo's root at all.
  const shown = projectDir === undefined ? toPosix(relative(root, path)) : toPosix(relative(process.cwd(), path));
  if (!check) {
    writeFileSync(path, content);
    continue;
  }
  if (!existsSync(path)) {
    cannot(
      `${shown} does not exist.\n` +
        `  A missing artifact is a broken setup, not drift.\n` +
        `  Remedy: ${rerun} && git add ${shown}`,
    );
  }
  if (readFileSync(path, 'utf8') !== content) drifted.push(shown);
}

if (drifted.length) {
  console.error(`permission-diff: ${drifted.length} artifact(s) out of date\n`);
  for (const path of drifted) console.error(`  ✗ ${path}`);
  console.error(
    `\n  The permission surface changed and the checkpoint was not regenerated.\n` +
      `  Run: ${rerun} — then READ the diff. Someone must approve it.\n`,
  );
  process.exit(1);
}

console.log(
  check
    ? `permission-diff: ${verticals.length} snapshot(s) match`
    : `permission-diff: wrote ${verticals.length} snapshot(s)`,
);
