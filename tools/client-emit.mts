#!/usr/bin/env tsx
/**
 * The browser-client checkpoint — a vertical's typed fetch client, emitted from its
 * model instead of written beside it.
 *
 * This file is the repo entry point: it finds the verticals that opted in, resolves the
 * exports their `package.json` names, writes or diffs the artifact. An app outside this
 * repository runs `substrat client` for the same job. Finding the named exports, and the
 * rendering, live in `@substrat-run/model-emit` (`renderClientFrom`, `renderClient`), where
 * they can be tested against schemas directly. `--check` catches a client that fell behind
 * its model; only a test catches a printer that has been mis-spelling a union inside an
 * array since the day it was written.
 *
 * ## What this replaces
 *
 * `demos/todo/app/src/api.ts` was 91 hand-written lines, and every fact in it already
 * existed in `spec/model.ts`. It was a second description of a declared thing, which is
 * the defect this repo already refuses everywhere else — the route table
 * (`mountOperations`), the OpenAPI document (`lint:api`), the permission surface
 * (`lint:permissions`), the migrations.
 *
 * It drifted the way a second description does. #811 declared `todo/list-items` paged
 * and #827 added two search reads; the client learned about none of them, so the app
 * rendered the first twenty items of a list as though that were the list, and shipped no
 * search at all. Nothing was red. Nothing could be — there was no gate over a file a
 * person maintained by remembering to.
 *
 * ## Opting in
 *
 * ```json
 * "substrat": {
 *   "client": {
 *     "model": "spec/model.ts",
 *     "entities": "todoEntities",
 *     "operations": "todoOperations",
 *     "out": "app/src/api.generated.ts",
 *     "name": "Todo"
 *   }
 * }
 * ```
 *
 * `substrat.client` itself may be a list of such objects, one per base URL the app serves.
 *
 * `model`, `entities` and `operations` also take lists — a vertical may split its model
 * across files, and one that composes engines names their operation bags and entities
 * too. A `model` entry that is not a path is a package specifier, resolved from the
 * VERTICAL's directory so pnpm's layout still refuses an undeclared import.
 *
 * Named rather than discovered by shape: two exports that both look like a bag of
 * entities is a coin flip, and a generator that guesses is one whose output nobody
 * trusts.
 *
 *   pnpm lint:client            re-emit every opted-in client
 *   pnpm lint:client --check    CI: exit 1 if an emitted client has drifted
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift, 2 = cannot run.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clientConfigs, clientModels, isModelFile, renderClientFrom, type ClientModule } from '../packages/model-emit/src/client-source.js';
import { ClientEmitError, type ClientConfig } from '../packages/model-emit/src/emit-client.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

/** Exit 2: the tool cannot do its job. Always names the remedy. */
function cannot(message: string): never {
  console.error(`client-emit: ${message}\n`);
  process.exit(2);
}

/** The library refuses whatever the author must fix, and has no opinion about exit codes. */
function orCannot<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    if (err instanceof ClientEmitError) cannot(err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// The sweep.
// ---------------------------------------------------------------------------


const opted: { rel: string; dir: string; config: ClientConfig }[] = [];
for (const group of ['demos', 'apps', 'packages']) {
  const groupDir = join(ROOT, group);
  let names: string[];
  try {
    names = readdirSync(groupDir);
  } catch {
    continue;
  }
  for (const n of names.sort()) {
    const dir = join(groupDir, n);
    if (!statSync(dir).isDirectory()) continue;
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { client?: unknown } };
    const declared = pkg.substrat?.client;
    if (!declared) continue;
    const rel = `${group}/${n}`;
    for (const config of orCannot(() => clientConfigs(rel, declared))) opted.push({ rel, dir, config });
  }
}

if (opted.length === 0) {
  cannot(
    `no vertical declares \`substrat.client\` in its package.json.\n` +
      `  demos/todo is expected to — a checkpoint that checks nothing must never print a green light.`,
  );
}

const drifted: string[] = [];
for (const { rel, dir, config } of opted) {
  const loadedModules: ClientModule[] = [];
  for (const relPath of clientModels(config)) {
    // A relative path is a file in this vertical; anything else is a package specifier,
    // which is how an engine's published schemas are reached. An engine declares its own
    // types and a vertical restating them is the defect this tool exists to remove, so
    // importing them is the only honest option.
    let loaded: Record<string, unknown>;
    if (isModelFile(relPath)) {
      const modelPath = join(dir, relPath);
      if (!existsSync(modelPath)) {
        cannot(`${rel}: substrat.client.model names ${relPath}, which does not exist`);
      }
      loaded = (await import(pathToFileURL(modelPath).href)) as Record<string, unknown>;
    } else {
      try {
        // Resolved from the VERTICAL's directory, not this tool's. pnpm's symlinked
        // layout means a package is reachable only from something that declared it,
        // which is the property that makes an undeclared import fail here rather than
        // resolve off a hoisted copy at the root.
        const require = createRequire(join(dir, 'package.json'));
        loaded = (await import(pathToFileURL(require.resolve(relPath)).href)) as Record<string, unknown>;
      } catch (err) {
        cannot(
          `${rel}: substrat.client.model names the package '${relPath}', which would not import.\n` +
            `  ${(err as Error).message}\n` +
            `  Remedy: declare it as a dependency, or build it first.`,
        );
      }
    }
    loadedModules.push({ label: relPath, exports: loaded });
  }

  const { content, operations } = orCannot(() => renderClientFrom(rel, config, loadedModules));
  const artifact = join(dir, config.out);

  if (!check) {
    writeFileSync(artifact, content);
    console.log(`client-emit: wrote ${rel}/${config.out} (${operations} operations)`);
    continue;
  }
  if (!existsSync(artifact)) {
    cannot(
      `${rel}/${config.out} does not exist.\n` +
        `  A missing artifact is a broken setup, not drift.\n` +
        `  Remedy: run \`pnpm lint:client\` and commit the result.`,
    );
  }
  if (readFileSync(artifact, 'utf8') !== content) drifted.push(`${rel}/${config.out}`);
}

if (check) {
  if (drifted.length) {
    console.error(
      `client-emit: client drift in ${drifted.join(', ')}.\n` +
        `  The model no longer matches the checked-in client — this is the exact drift that\n` +
        `  left demos/todo's app unable to page or search after #811 and #827.\n` +
        `  Run \`pnpm lint:client\` and commit the diff.`,
    );
    process.exit(1);
  }
  console.log(`client-emit: ${opted.length} client(s) clean`);
}
