#!/usr/bin/env node
/**
 * A worker imports no node builtin its compatibility flags do not give it (#2245).
 *
 * workerd resolves `node:async_hooks` only under `nodejs_als` or `nodejs_compat`, and every
 * other `node:*` module only under `nodejs_compat`. Without the flag a bundle that imports one
 * builds, uploads, and then fails to start: `No such module "node:async_hooks"`. A node suite
 * cannot see that, because node has every module, and a workerd suite may run under its own
 * flags. An import in a shared package (vertical-host's invocation log, which every
 * deployed vertical and the dashboard bundle) breaks every flagless worker at once — the
 * dashboard's deploy in a release would fail after the control plane and the router had already
 * shipped.
 *
 * So this bundles each worker under workerd conditions and refuses reachable static,
 * dynamic, and CommonJS imports of a builtin its flags do not give it, including guards. The
 * shared rule lives in the CLI, which also runs it before upload. The platform entry the
 * control plane puts in front of a pushed vertical is not part of any bundle here; the
 * uploader adds `nodejs_als` for it (`withPlatformEntry`).
 *
 * The workers are `tools/worker-entries.mjs`'s: every tracked `wrangler.jsonc` with a `main`,
 * every vertical declaring `substrat.runtimeNeeds`, and the scaffold template.
 *
 *   pnpm lint:worker-node-imports
 *   pnpm test:worker-node-imports     the rule, on fixtures
 *
 * The root scripts build `packages/cli/dist` before loading this shared rule.
 */
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { workerEntries } from './worker-entries.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliDist = join(ROOT, 'packages/cli/dist');
if (!existsSync(join(cliDist, 'worker-node-imports.js')) || !existsSync(join(cliDist, 'push.js'))) {
  throw new Error('CLI build is missing; run `pnpm --filter @substrat-run/cli... build` before running this tool.');
}
const { builtinsAllowedBy, refusedBuiltins, workerNodeImportOffence } = await import(pathToFileURL(join(cliDist, 'worker-node-imports.js')).href);

async function main() {
  const { workers, unreadable } = await workerEntries();
  const offences = [...unreadable];

  const checked = [];
  for (const w of workers) {
    const flags = Array.isArray(w.cfg.compatibility_flags) ? w.cfg.compatibility_flags : [];
    if (builtinsAllowedBy(flags) === 'all') continue;
    const entry = join(w.dir, w.cfg.main);
    if (!existsSync(entry)) {
      offences.push(`${w.name}: its entry ${relative(ROOT, entry)} does not exist`);
      continue;
    }
    let found;
    try {
      found = await refusedBuiltins(entry, flags);
    } catch (e) {
      const why = (e.errors ?? []).map((x) => `${x.text}${x.location ? ` (${x.location.file})` : ''}`).slice(0, 3);
      offences.push(`${w.name}: could not bundle ${relative(ROOT, entry)}: ${why.join('; ') || e.message}`);
      continue;
    }
    checked.push(`${w.name} ${JSON.stringify(flags)}`);
    const offence = workerNodeImportOffence(entry, flags, found);
    if (offence) offences.push(`${w.name}: ${offence}`);
  }

  if (offences.length) {
    console.error(`worker-node-imports: ${offences.length} worker(s) would not start on workerd:\n\n  ${offences.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`worker-node-imports: ${checked.length} worker bundle(s) without nodejs_compat import no builtin their flags lack:\n  ${checked.join('\n  ')}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
