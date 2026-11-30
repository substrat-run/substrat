#!/usr/bin/env node
/**
 * A deployable vertical mounts `invocationLog()` FIRST, or it has no tenant-facing logs.
 *
 * Observability is keyed on the deployed unit — a worker script — and one vertical's
 * script serves every tenant that installed it. Script-grain data is therefore safe for
 * staff and for the vertical's builder and unsafe for an installer, whose own numbers are
 * inseparable from everyone else's (`docs/architecture/observability.md` §3). The router
 * stamps the tenant onto the datapoints and log lines IT emits, which is why tenant-keyed
 * *metrics* need nothing from a vertical. Logs are the other half, and the router cannot
 * supply it: a trace does not cross the dispatch hop. Verified against production — a
 * router line's `traceId` reaches `substrat-control-plane` (a service binding) and never
 * the dispatched vertical, and every vertical event is a trace of exactly one event.
 *
 * So each vertical writes the line itself, and this refuses the two ways that goes wrong.
 *
 * ## Why ORDER is the thing being checked, not just presence
 *
 * Hono composes matching handlers in REGISTRATION order and stops at the first that
 * returns a response. Middleware registered after a route therefore never wraps that
 * route — silently, with no error anywhere. A vertical that mounts the log below some of
 * its routes gets lines for part of its surface and silence for the rest, and the silence
 * is indistinguishable from no traffic. That is strictly worse than mounting nothing,
 * because it is a wrong answer wearing the clothes of a right one.
 *
 * A helper handed the app (`door.mount(app)`) registers routes as surely as `app.get` does,
 * so it counts as a registration (#3526).
 *
 * ## Why a gate and not a sentence in CLAUDE.md
 *
 * The same reason `lint:vite-proxy` exists. That rule was prose for a year while nine of
 * eleven demo configs violated it and every suite stayed green, because no test reaches
 * `server.ts` (#1388). This rule has the identical shape: no scenario suite drives the
 * mounted app, so a vertical that forgets the middleware is green here and empty in
 * production, where nobody is looking until a tenant asks why their logs are blank.
 *
 * ## Scope
 *
 * A package is in scope when it declares `substrat.slug` (it is a vertical) AND has the entry
 * `substrat push` deploys (`deployedEntryOf`: `runtimeNeeds.entry`, else its `wrangler.jsonc`'s
 * `main`, else `src/worker.ts`). Local-only demos — the ones with a `server.ts`
 * harness and no worker entry — are deliberately out: they run with no router in front,
 * so no request carries an asserted tenant and the middleware would emit nothing anyway.
 * The scaffold template is in scope explicitly, since every future vertical starts there.
 *
 * Text, not an AST — a loud false positive beats a silent pass.
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deployedEntryOf, invocationLogOffence } from '../packages/boundary-lint/dist/index.js';
import { packageJson } from '../packages/create-substrat/project-files.js';

/** Where verticals live. The template is not a workspace member, so it is named directly. */
const ROOTS = ['demos', 'engines', 'apps'];
const TEMPLATE = 'packages/create-substrat/template';
/** The builder studio's project entry: not a package, so named directly (`apps/builder/project/README.md`). */
const BUILDER_ENTRY = 'apps/builder/project/src/worker.ts';

/** A top-level Hono app, however it is typed. */
const CONSTRUCTS_APP = /^const app = new Hono\b/m;
/**
 * The predicate is boundary-lint's R10 (#1746), imported rather than restated: the same
 * definition runs in every external vertical's `substrat-boundary-lint` and `substrat push`,
 * so this repo's gate and theirs cannot drift apart.
 */
const offence = invocationLogOffence;

// ── The predicate has to be able to tell its own cases apart, or a green run means
//    nothing. Same guard `lint:vite-proxy` carries, for the same reason.
const CONFIGURED = "app.use(\n  '*',\n  invocationLog<Env>({\n    routerSecret: (env) => env.ROUTER_SECRET,\n  }),\n);";
const SELF_TEST = [
  [`const app = new Hono();\n${CONFIGURED}\napp.get('/x', h);`, false],
  [`const app = new Hono<{ Bindings: Env }>();\napp.get("/x", h);`, true],
  [`const app = new Hono();\napp.get('/x', h);\n${CONFIGURED}`, true],
  // Mounted first, but verifying nothing — writes no lines at all.
  ["const app = new Hono();\napp.use('*', invocationLog());\napp.get('/x', h);", true],
  // The one-line spelling, still configured.
  ["const app = new Hono();\napp.use('*', invocationLog<Env>({ routerSecret: (e) => e.ROUTER_SECRET }));\napp.get('/x', h);", false],
  // A call handed the app registers routes too (#3526).
  [`const app = new Hono();\ndoor.mount(app);\n${CONFIGURED}`, true],
  [`const app = new Hono();\n${CONFIGURED}\ndoor.mount(app);`, false],
  ['const notAnApp = 1;\n', false],
];
const drift = SELF_TEST.filter(([src, shouldFail]) => Boolean(offence(src)) !== shouldFail);
if (drift.length > 0) {
  console.error('invocation-log: the predicate no longer tells its own cases apart:');
  for (const [src] of drift) console.error(`  ${JSON.stringify(src)} -> ${offence(src)}`);
  process.exit(2);
}


/** Every directory that declares a vertical slug and ships a worker entry, with that entry. */
function verticals() {
  const found = [];
  for (const root of ROOTS) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      const manifest = join(dir, 'package.json');
      if (!existsSync(manifest)) continue;
      let pkg;
      try {
        pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      } catch {
        continue;
      }
      const entry = join(dir, deployedEntryOf(dir, pkg.substrat ?? {}));
      if (pkg.substrat?.slug && existsSync(entry)) found.push({ dir, entry });
    }
  }
  // The template's package.json is written by create-substrat, so its deployed entry is read there.
  const template = join(TEMPLATE, deployedEntryOf(TEMPLATE, JSON.parse(packageJson('template')).substrat));
  if (existsSync(template)) found.push({ dir: TEMPLATE, entry: template });
  // The builder studio's project entry (#3524), the generic worker every build is laid down with.
  if (existsSync(BUILDER_ENTRY)) found.push({ dir: dirname(BUILDER_ENTRY), entry: BUILDER_ENTRY });
  return found;
}

/**
 * The app-constructing files reachable from the DEPLOYED entry, found by walking relative
 * imports out from the entry (`src/worker.ts`, or the generated one).
 *
 * Not "every file under src/ that constructs an app", which was the first cut and was
 * wrong: most of these packages also ship a `server.ts` local dev harness that builds its
 * own Hono app for `node`. That app runs with no router in front of it, so no request
 * carries an asserted tenant and the middleware would emit nothing — requiring the mount
 * there would be demanding a no-op, and the gate would be training people to add lines
 * that do nothing. The deployed entry is the one the router dispatches to, and reachability
 * from `worker.ts` is exactly that distinction.
 */
function appFiles(entry) {
  const seen = new Set();
  const found = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    if (CONSTRUCTS_APP.test(source)) found.push(file);
    // Relative imports only — a constructed app never comes from a published package.
    for (const m of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const rel = m[1].replace(/\.js$/, '.ts');
      queue.push(join(file, '..', rel));
    }
  }
  return found;
}

const dirs = verticals();
if (dirs.length === 0) {
  console.error('invocation-log: found no deployable vertical — the check would pass by scanning nothing.');
  process.exit(2);
}

const offenders = [];
let checked = 0;
for (const { dir, entry } of dirs) {
  const files = appFiles(entry);
  if (files.length === 0) {
    // A vertical with a worker entry but no constructed app is a shape this gate does not
    // understand. Say so rather than counting it as a pass.
    offenders.push(`${dir}: no file under src/ constructs a top-level Hono app`);
    continue;
  }
  for (const file of files) {
    checked++;
    const why = offence(readFileSync(file, 'utf8'));
    if (why) offenders.push(`${file}: ${why}`);
  }
}

if (offenders.length > 0) {
  console.error("invocation-log: a vertical's tenant-facing logs would be partly or wholly empty.");
  console.error('  Mount it directly after the app is constructed, before any route, and');
  console.error('  give it the same answers this worker gives `readRoutedNode` in `nodeFor`:');
  console.error("    app.use('*', invocationLog<Env>({");
  console.error('      routerSecret: (env) => env.ROUTER_SECRET,');
  console.error("      allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',");
  console.error('    }));   // from \'@substrat-run/vertical-host\'');
  for (const o of offenders) console.error(`  ${o}`);
  process.exit(1);
}
console.log(`invocation-log: ok (${checked} app file(s) across ${dirs.length} deployable vertical(s))`);
