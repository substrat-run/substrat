#!/usr/bin/env node
// Which workspace packages a PR's CI has to typecheck, build and test, and how the
// tests split across the parallel shard jobs (.github/workflows/ci.yml).
//
// The rule is the one the workflow always had: the packages with a changed file plus
// everything that depends on them (pnpm's own `...[base]`), widened to EVERYTHING the
// moment a change lands somewhere that could feed a typecheck or a test without living
// in a package. What this adds is the lockfile. `pnpm-lock.yaml` used to widen on its
// own, so a PR that added one dependency to one package ran the whole repo. Now its
// diff is read: each workspace importer whose block changed, and each importer whose
// resolved dependency closure reaches a changed `packages:`/`snapshots:` entry, joins
// the selection (plus its dependents). Anything the reader cannot attribute — a
// changed top-level section (settings, overrides, catalogs, lockfileVersion, …), an
// entry no importer reaches, a change to third-party entries with no importer change
// at all, the root importer, a line it does not recognise — falls back to everything
// and says why. A gate that skips work must never guess.
//
// A push to main selects everything, less each unit that already passed with identical
// inputs ("Passed units" below), and the nightly run tests every unit with no exception, so
// if the graph ever lies main goes red within a day instead of a PR going green forever.
//
//   node tools/ci-scope.mjs                   # the whole selection (checks job)
//   node tools/ci-scope.mjs --shard 2 --of 3  # one test shard's slice of it
//   node tools/ci-scope.mjs --base <ref>      # a dry run against another base
//
// On a pull_request the base is HEAD^1: the checkout is GitHub's merge commit, whose
// first parent is the base branch exactly as it was merged against, so every job in
// the run agrees on it no matter when it fetched. Outputs go to $GITHUB_OUTPUT when set.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ── Changed files ───────────────────────────────────────────────────────────

export const MEMBERS = /^(packages|engines|connectors|demos|apps)\//;
// Paths that cannot feed a typecheck or a test. tools/ can (template-sync.mjs writes
// packages/template-check's sources), and so can pnpm-workspace.yaml (the catalog),
// tsconfig.base.json and the workflow, so none of those are here.
export const INERT =
  /^(docs\/|\.changeset\/|\.claude\/|\.githooks\/|\.vscode\/|[^/]+\.md$|LICENSE|\.gitignore$|\.editorconfig$)/;
export const LOCKFILE = 'pnpm-lock.yaml';

export function classify(files) {
  const widening = [];
  let inMembers = 0;
  let lockfile = false;
  for (const f of files) {
    if (MEMBERS.test(f)) inMembers++;
    else if (f === LOCKFILE) lockfile = true;
    else if (!INERT.test(f)) widening.push(f);
  }
  return { widening, inMembers, lockfile };
}

// ── The lockfile ────────────────────────────────────────────────────────────
//
// pnpm writes lockfile v9 in one fixed shape, so this reads that shape strictly
// instead of carrying a YAML parser: a line it does not expect is a throw, and a
// throw is "everything". Only three things are read structurally — the top-level
// sections, the entries of importers/packages/snapshots, and the dependency edges
// between them; everything else is compared as the raw text pnpm wrote.

const DEP_GROUPS = new Set(['dependencies', 'devDependencies', 'optionalDependencies']);

function unquote(s) {
  if (s.startsWith("'")) {
    if (!s.endsWith("'") || s.length < 2) throw new Error(`unterminated quote: ${s}`);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('"')) return JSON.parse(s);
  return s;
}

// `key:` or `key: value`, with the key possibly quoted.
function splitKey(body, lineNo) {
  const m = /^('(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^'":][^:]*?):(?: (.*))?$/.exec(body);
  if (!m) throw new Error(`line ${lineNo}: cannot read "${body}"`);
  return { key: unquote(m[1]), value: m[2] };
}

export function parseLockfile(text) {
  const lines = text.split('\n');
  const sections = new Map(); // name -> raw text of the whole section
  const entries = { importers: new Map(), packages: new Map(), snapshots: new Map() };
  let section = null;
  let entry = null; // { raw: string[], deps: Map, group }
  let blockIndent = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const n = i + 1;
    if (line.trim() === '') {
      if (blockIndent !== null) {
        sections.get(section).push(line);
        if (entry !== null) entry.raw.push(line);
      }
      continue;
    }
    const indent = line.length - line.trimStart().length;
    // Scalar content is free text; the next nonblank line at the key's depth closes it.
    if (blockIndent !== null && indent > blockIndent) {
      sections.get(section).push(line);
      if (entry !== null) entry.raw.push(line);
      continue;
    }
    blockIndent = null;
    if (line === '---' || line.startsWith('--- ')) throw new Error(`line ${n}: multi-document lockfile`);
    if (indent % 2 !== 0) throw new Error(`line ${n}: odd indentation`);
    if (/: [|>](?:[+-][1-9]?|[1-9][+-]?)?$/.test(line)) blockIndent = indent;
    if (indent === 0) {
      const { key } = splitKey(line, n);
      if (sections.has(key)) throw new Error(`line ${n}: section ${key} twice`);
      section = key;
      sections.set(key, [line]);
      entry = null;
      continue;
    }
    if (section === null) throw new Error(`line ${n}: content before any section`);
    sections.get(section).push(line);
    if (!(section in entries)) continue;
    if (indent === 2) {
      const { key, value } = splitKey(line.slice(2), n);
      if (value !== undefined && value !== '{}') throw new Error(`line ${n}: unexpected inline entry`);
      if (entries[section].has(key)) throw new Error(`line ${n}: ${section} entry ${key} twice`);
      entry = { raw: [line], deps: new Map(), group: null };
      entries[section].set(key, entry);
      continue;
    }
    if (entry === null) throw new Error(`line ${n}: nested line outside an entry`);
    entry.raw.push(line);
    if (section === 'packages') continue; // resolution metadata only: compared as text
    if (indent === 4) {
      const { key, value } = splitKey(line.slice(indent), n);
      entry.group = DEP_GROUPS.has(key) && value === undefined ? key : null;
      entry.depName = null;
      continue;
    }
    if (entry.group === null) continue; // inside a key we do not read (peerDependencies, …)
    const { key, value } = splitKey(line.slice(indent), n);
    if (section === 'snapshots') {
      if (indent !== 6 || value === undefined) throw new Error(`line ${n}: unexpected snapshot edge`);
      entry.deps.set(`${entry.group}\0${key}`, { name: key, version: unquote(value) });
    } else if (indent === 6) {
      if (value !== undefined) throw new Error(`line ${n}: unexpected importer edge`);
      entry.depName = key;
    } else if (indent === 8 && entry.depName !== null) {
      if (key === 'version') {
        entry.deps.set(`${entry.group}\0${entry.depName}`, { name: entry.depName, version: unquote(value ?? '') });
      } else if (key !== 'specifier') {
        throw new Error(`line ${n}: unexpected importer field ${key}`);
      }
    } else {
      throw new Error(`line ${n}: unexpected importer line`);
    }
  }
  const raw = (lines) => lines.join('\n');
  const flat = (m) => new Map([...m].map(([k, e]) => [k, { raw: raw(e.raw), deps: [...e.deps.values()] }]));
  return {
    sections: new Map([...sections].map(([k, v]) => [k, raw(v)])),
    importers: flat(entries.importers),
    packages: flat(entries.packages),
    snapshots: flat(entries.snapshots),
  };
}

// `vitest@3.2.7(@types/node@22.20.1)(…)` → `vitest@3.2.7`: the packages: key a snapshot is an instance of.
export const packageKeyOf = (snapshotKey) => {
  const at = snapshotKey.indexOf('(');
  return at === -1 ? snapshotKey : snapshotKey.slice(0, at);
};

function snapshotKeyOf(doc, { name, version }) {
  if (version.startsWith('link:')) return null; // a workspace edge: its own importer block says if it moved
  const direct = `${name}@${version}`;
  if (doc.snapshots.has(direct)) return direct;
  if (doc.snapshots.has(version)) return version; // an alias: `name: real-name@1.2.3`
  throw new Error(`${name}@${version} resolves to no snapshot`);
}

function closure(doc, deps) {
  const seen = new Set();
  const stack = deps.map((d) => snapshotKeyOf(doc, d)).filter(Boolean);
  while (stack.length > 0) {
    const key = stack.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const d of doc.snapshots.get(key).deps) {
      const next = snapshotKeyOf(doc, d);
      if (next !== null && !seen.has(next)) stack.push(next);
    }
  }
  return seen;
}

function changedKeys(a, b) {
  const out = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k)?.raw !== b.get(k)?.raw) out.push(k);
  }
  return out.sort();
}

const STRUCTURED = new Set(['importers', 'packages', 'snapshots']);

/**
 * The workspace importers (lockfile keys: `.`, `packages/kernel`, …) whose resolved
 * dependencies differ between two lockfiles — or `{ everything: reason }` when the
 * difference cannot be pinned to importers.
 */
export function lockfileScope(baseText, headText) {
  let base, head;
  try {
    base = parseLockfile(baseText);
    head = parseLockfile(headText);
  } catch (e) {
    return { everything: `${LOCKFILE} could not be read (${e.message})` };
  }
  const sections = changedKeys(
    new Map([...base.sections].filter(([k]) => !STRUCTURED.has(k)).map(([k, v]) => [k, { raw: v }])),
    new Map([...head.sections].filter(([k]) => !STRUCTURED.has(k)).map(([k, v]) => [k, { raw: v }])),
  );
  if (sections.length > 0) return { everything: `${LOCKFILE} changed outside its entries: ${sections.join(', ')}` };

  const importers = new Set(changedKeys(base.importers, head.importers));
  const changedPackages = changedKeys(base.packages, head.packages);
  const changedSnapshots = new Set(changedKeys(base.snapshots, head.snapshots));
  // A changed packages: entry (its resolution, engines, …) changes every snapshot of it.
  for (const doc of [base, head]) {
    for (const k of doc.snapshots.keys()) if (changedPackages.includes(packageKeyOf(k))) changedSnapshots.add(k);
  }
  const unmatched = changedPackages.filter((p) => ![...changedSnapshots].some((s) => packageKeyOf(s) === p));
  if (unmatched.length > 0) return { everything: `${LOCKFILE} packages entries with no snapshot: ${unmatched.slice(0, 5).join(', ')}` };

  if (changedSnapshots.size > 0 && importers.size === 0) {
    // Attributable in principle — the closure walk below would find the importers —
    // but a bump nobody asked a package for is exactly where a surprise lives, and it
    // is rare enough that running everything costs little.
    return { everything: `${LOCKFILE} changed third-party entries without changing any importer` };
  }

  // Every importer whose closure, before or after, touches a changed entry.
  const reached = new Set();
  try {
    for (const doc of [base, head]) {
      for (const [key, { deps }] of doc.importers) {
        let hit = false;
        for (const s of closure(doc, deps)) {
          if (changedSnapshots.has(s)) {
            reached.add(s);
            hit = true;
          }
        }
        if (hit) importers.add(key);
      }
    }
  } catch (e) {
    return { everything: `${LOCKFILE} could not be walked (${e.message})` };
  }
  const orphans = [...changedSnapshots].filter((s) => !reached.has(s));
  if (orphans.length > 0) {
    return { everything: `${LOCKFILE} entries no importer reaches: ${orphans.slice(0, 5).join(', ')}${orphans.length > 5 ? ', …' : ''}` };
  }
  if (importers.has('.')) return { everything: `${LOCKFILE} changed the root importer's dependencies (tools/ and every script run on them)` };
  return { importers: [...importers].sort() };
}

// ── Shards ──────────────────────────────────────────────────────────────────
//
// Units are spread by measured seconds (WEIGHTS). A unit missing there gets DEFAULT_WEIGHT and still
// lands in a shard; a stale weight costs balance, never coverage.
//
// A unit is a package's `test` script, or — for a package listed in PARTS — one of the
// scripts that together make up its `test`. adapter-cloudflare's suite is one workerd
// running every file in series (`fileParallelism: false`), and at 18 minutes it would be the whole
// length of whichever shard it landed in: no amount of balancing the other packages could shorten
// it. Its files cannot run side by side inside vitest either — every file shares one
// workerd and its heap, which runs out at two workers — so the split is across jobs. Its
// contract suites are three files, each a part; every other file is split in four by vitest's own
// `--shard`, and the five extra vitest configs its `test` script runs are a part of their own. The scripts partition the suite by construction: the contract parts name their files,
// the rest parts exclude exactly those files and take one `--shard` each, so a new test file lands
// in a rest part and is never lost.

export const PARTS = {
  'packages/adapter-cloudflare': [
    'test:contract-hosts', 'test:contract-switch', 'test:contract-data',
    'test:rest-1', 'test:rest-2', 'test:rest-3', 'test:rest-4', 'test:extras',
  ],
  // One workerd in series too. vitest's `--shard` halves it, and each half passes without the other.
  // The idle day counts everything every object does and keeps a run of its own.
  'apps/control-plane': ['test:rest-1', 'test:rest-2', 'test:idle-day'],
};

// The heaviest parts get a shard each, so two of them never queue behind one another; the
// lighter ones are balanced by weight with everything else.
export const PINNED = {
  'packages/adapter-cloudflare#test:contract-hosts': 0,
  'packages/adapter-cloudflare#test:contract-switch': 1,
  'packages/adapter-cloudflare#test:rest-1': 3,
  'packages/adapter-cloudflare#test:rest-2': 4,
  'packages/adapter-cloudflare#test:rest-3': 5,
};

// Seconds per unit that it adds to its shard: the median of three whole runs of main on 2027-01-01
// (53118114313, 53122238326, 53127115605). Three, because one runner is up to twice as fast as the
// next: the same part took 321 s in one of them and 616 s in another. A shard runs its whole packages
// side by side (`pnpm -r`, two at a time) and then each part alone, so a whole package weighs half its
// vitest Duration, and a part all of it plus 8 s for its process and workerd.
// apps/control-plane ran whole in those runs: 1108 s, halved, and its idle day beside it.
export const WEIGHTS = {
  'packages/adapter-cloudflare#test:rest-2': 880, 'packages/adapter-cloudflare#test:rest-1': 777,
  'packages/adapter-cloudflare#test:rest-3': 773, 'packages/adapter-cloudflare#test:extras': 737,
  'packages/adapter-cloudflare#test:contract-hosts': 575, 'apps/control-plane#test:rest-1': 562,
  'apps/control-plane#test:rest-2': 562, 'packages/adapter-cloudflare#test:rest-4': 496,
  'packages/adapter-cloudflare#test:contract-switch': 431, 'packages/adapter-cloudflare#test:contract-data': 370,
  'demos/auth-server': 242, 'packages/control-plane-api': 201, 'demos/ticket0': 144, 'apps/dashboard': 141,
  'apps/builder': 101, 'packages/adapter-sqlite': 94, 'packages/cli': 92, 'apps/control-plane#test:idle-day': 46,
  'packages/vertical-host': 44, 'packages/kernel': 43, 'apps/dashboard/web': 39, 'demos/manyfold': 38,
  'demos/todo': 38, 'packages/builder-workspace': 24, 'apps/tcp-bridge': 22, 'apps/vertical-egress': 22,
  'packages/attachment-extractors': 22, 'demos/tock': 21, 'packages/contracts': 21, 'engines/notifications': 18,
  'apps/router': 16, 'packages/template-check': 15, 'apps/console': 14, 'connectors/microsoft365': 13,
  'connectors/scrive': 13, 'connectors/stripe': 13, 'connectors/woocommerce': 13, 'engines/invites': 11,
  'connectors/fortnox': 10, 'demos/notes': 10, 'engines/protocol': 10, 'connectors/mail-in': 8,
  'packages/elements': 8, 'connectors/bolagsverket': 7, 'connectors/planima': 7, 'engines/assistant': 7,
  'engines/invoicing': 7, 'packages/platform-host': 7, 'engines/metering': 6, 'engines/workorder': 6,
  'packages/contract-tests': 6, 'connectors/shopify': 5, 'engines/absence': 5, 'engines/booking': 5,
  'packages/dev-issuer': 5, 'packages/vertical-auth': 5, 'demos/start': 4, 'apps/billing': 3, 'connectors/ics': 3,
  'packages/builder-generator': 3, 'packages/imap-server': 3, 'packages/model-emit': 3, 'packages/ui': 3,
  'apps/docs': 2, 'apps/social-relay': 2, 'packages/app-client': 2, 'packages/model-providers': 2,
  'packages/model-view': 2, 'apps/builder/web': 1, 'demos/ticket0/app': 1, 'demos/todo/app': 1,
  'packages/adapter-email': 1, 'packages/boundary-lint': 1, 'packages/console-data': 1,
  'packages/control-plane-client': 1, 'packages/oidc-rp': 1, 'packages/psl': 1,
};
export const DEFAULT_WEIGHT = 3;

/**
 * The units a selection is tested as: a package's `test`, or each of its PARTS. A part is
 * named `<package>#<script>` and keyed in PINNED and WEIGHTS as `<dir>#<script>`.
 */
export function unitsOf(packages) {
  return packages.flatMap((p) =>
    PARTS[p.dir] ? PARTS[p.dir].map((script) => ({ name: `${p.name}#${script}`, dir: `${p.dir}#${script}` })) : [p],
  );
}

/** A unit name's package and script: `{ name, script }`, the script `test` for a whole package. */
export function parseUnit(unit) {
  const i = unit.indexOf('#');
  return i === -1 ? { name: unit, script: 'test' } : { name: unit.slice(0, i), script: unit.slice(i + 1) };
}

/**
 * Split `packages` ([{ name, dir }]) into `n` shards of units (see `unitsOf`): pinned
 * units first, then the rest heaviest-first onto the lightest shard. Deterministic for
 * the same input, so every job in a run computes the same split. Throws unless the
 * shards partition the units exactly — a unit in no shard would be tests nobody runs.
 */
export function assignShards(packages, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`shard count must be a positive integer, got ${n}`);
  const units = unitsOf(packages);
  const shards = Array.from({ length: n }, () => ({ load: 0, packages: [] }));
  const weight = (p) => WEIGHTS[p.dir] ?? DEFAULT_WEIGHT;
  const rest = [];
  for (const p of units) {
    const pin = PINNED[p.dir];
    if (pin !== undefined && pin < n) {
      shards[pin].packages.push(p);
      shards[pin].load += weight(p);
    } else rest.push(p);
  }
  rest.sort((a, b) => weight(b) - weight(a) || a.dir.localeCompare(b.dir));
  for (const p of rest) {
    const target = shards.reduce((lo, s, i) => (s.load < shards[lo].load ? i : lo), 0);
    shards[target].packages.push(p);
    shards[target].load += weight(p);
  }
  const out = shards.map((s) => s.packages.map((p) => p.name).sort());
  assertPartition(units.map((p) => p.name), out);
  return out;
}

export function assertPartition(selection, shards) {
  const seen = new Map();
  for (const [i, shard] of shards.entries()) {
    for (const name of shard) {
      if (seen.has(name)) throw new Error(`${name} is in shard ${seen.get(name) + 1} and shard ${i + 1}`);
      seen.set(name, i);
    }
  }
  const missing = selection.filter((name) => !seen.has(name));
  const extra = [...seen.keys()].filter((name) => !selection.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`shards do not partition the selection — missing: [${missing.join(', ')}], extra: [${extra.join(', ')}]`);
  }
}

// The CLI's push suite bundles these demos' permission surfaces. Their declared
// dependencies must be built even when no demo test is selected; pnpm's `name...`
// selector follows the edge from each demo to its engines.
export const BUILD_READS = [
  {
    reader: '@substrat-run/cli',
    packages: ['@substrat-run/demo-ticket0', '@substrat-run/demo-tock'],
    suite: 'packages/cli/test/push-attachment-store.test.ts',
  },
  // The dev suite imports vertical-host's built `invocation-log`; the push harness (push-harness.ts, used by
  // push-data-loss.test.ts) links the built kernel and adapter-sqlite into its fixture and skips its cases when
  // they are absent. The CLI declares none of the three.
  {
    reader: '@substrat-run/cli',
    packages: ['@substrat-run/vertical-host', '@substrat-run/kernel', '@substrat-run/adapter-sqlite'],
    suite: 'packages/cli/test/dev.test.ts',
  },
  // The store hops bundle the router's store-call source, which imports the adapter's built
  // `routing` entry (K-64, #2995).
  {
    reader: '@substrat-run/vertical-egress',
    packages: ['@substrat-run/adapter-cloudflare'],
    suite: 'apps/vertical-egress/test/child-store-hop.workerd.test.ts',
  },
  // The source-clone cases import the builder's `project-repository.ts` by path, which imports
  // `@substrat-run/builder-workspace`'s built `edge` entry (#4680). Building the builder app
  // builds that package with it.
  {
    reader: '@substrat-run/dashboard',
    packages: ['@substrat-run/builder'],
    suite: 'apps/dashboard/test/deployments-role-gate.test.ts',
  },
  // The kernel-scope suite (and `end-form-bundle.test.ts`) reads the built adapter, and the platform host's prebuilt module, off disk (#5613).
  // Not devDependencies: each of them depends on control-plane-api for its own tests, which would be a cycle.
  {
    reader: '@substrat-run/control-plane-api',
    packages: ['@substrat-run/adapter-cloudflare', '@substrat-run/platform-host'],
    suite: 'packages/control-plane-api/test/kernel-scope-bundle.test.ts',
  },
  // The gate's suite bundles the three platform workers from their source, which import what they depend on
  // built (D-91). Not devDependencies: an app does not depend on the platform it is pushed to.
  {
    reader: '@substrat-run/demo-tock',
    packages: ['@substrat-run/control-plane', '@substrat-run/router', '@substrat-run/vertical-egress'],
    suite: 'demos/tock/test/gate.test.ts',
  },
  // The facet-move fixture's suite signs in at the dev issuer's built entry (#3466).
  {
    reader: '@substrat-run/adapter-cloudflare',
    packages: ['@substrat-run/dev-issuer'],
    suite: 'packages/adapter-cloudflare/facet-move-fixture/harness.ts',
  },
];

/**
 * What a shard builds before it tests `names`: each of them, the workspace packages
 * nested under its directory (a demo's `app/`, `admin/`), and — through pnpm's `name...`
 * — everything those depend on. The nesting is not a declared edge: a demo's
 * `pretypecheck` inlines its built `app/dist` into `src/assets.generated.ts`, and its
 * suites assert against that SPA, so the app must be built even though nothing imports it.
 */
export function buildNames(names, all) {
  const dirs = all.filter((p) => names.includes(p.name)).map((p) => `${p.dir}/`);
  const nested = all.filter((p) => dirs.some((d) => p.dir.startsWith(d))).map((p) => p.name);
  const readByTests = BUILD_READS.filter((edge) => names.includes(edge.reader)).flatMap((edge) => edge.packages);
  return [...new Set([...names, ...nested, ...readByTests])].sort();
}

/**
 * `names` plus the workspace members whose directory encloses one of them — the inverse
 * of buildNames' nesting, and undeclared for the same reason. A demo's suites assert
 * against its built `app/`, so a change that lands only inside the app has to test the
 * demo too; pnpm's selector follows declared edges and would select the app alone.
 */
export function enclosingNames(names, all) {
  const dirs = all.filter((p) => names.includes(p.name)).map((p) => p.dir);
  const enclosing = all.filter((p) => dirs.some((d) => d.startsWith(`${p.dir}/`))).map((p) => p.name);
  return [...new Set([...names, ...enclosing])].sort();
}

/**
 * Suites that read another package's files off disk by path, so a change there has to
 * test them — an edge no `package.json` can declare, because nothing is imported. Each
 * entry names the reading package, the paths it reads, and the suite doing it.
 * apps/console's SKU test scans every engine's `entitlementKey`, so a new engine is red
 * in its own PR rather than on main after it (#2164 went red that way). A suite that runs
 * a script under tools/ needs no entry: a change there already runs everything.
 */
export const READS = [
  // The gate's suite runs the three platform workers on the TEST settings of their own wrangler.jsonc (D-91).
  {
    reader: '@substrat-run/demo-tock',
    paths: /^apps\/(?:control-plane|router|vertical-egress)\/(?:src\/|wrangler\.jsonc$)/,
    suite: 'demos/tock/test/gate.test.ts',
  },
  // Notes' module as a plugin's facet, built from its source by path: Notes depends on Todo, so the edge cannot be declared (#3535).
  {
    reader: '@substrat-run/demo-todo',
    paths: /^demos\/notes\/(?:src|spec)\//,
    suite: 'demos/todo/test/workerd-plugin-releases/plugin-releases.test.ts',
  },
  { reader: '@substrat-run/console', paths: /^engines\/[^/]+\/src\/index\.ts$/, suite: 'apps/console/test/skus.test.ts' },
  // The engine keys contracts publishes, held to what every engine declares on disk.
  {
    reader: '@substrat-run/contracts',
    paths: /^engines\/[^/]+\/src\/index\.ts$/,
    suite: 'packages/contracts/test/entitlement-namespace.test.ts',
  },
  // The IMAP handler's types held assignable to the inbound contract's real ones, which it imports by path (#5228).
  {
    reader: '@substrat-run/imap-server',
    paths: /^apps\/tcp-bridge\/src\/inbound\.ts$/,
    suite: 'packages/imap-server/test/contract.test.ts',
  },
  // The builder studio's node dev server, compiled against the template by template-check's
  // typecheck script (tools/template-sync.mjs materializes it into packages/template-check/builder,
  // #3524, #3591). A file copy, like the template's own, and the builder is too heavy a build to declare.
  {
    reader: '@substrat-run/template-check',
    paths: /^apps\/builder\/project\//,
    suite: 'packages/template-check/package.json',
  },
  // The local source answered over a real vertical's artifacts, not only the suite's world.
  {
    reader: '@substrat-run/console-data',
    paths: /^demos\/todo\/(model\.json|PERMISSIONS\.md)$/,
    suite: 'packages/console-data/test/local.test.ts',
  },
  // The recording the environment-recorded fixture ships, answered and refused by the real dispatch (D-93 Q4).
  {
    reader: '@substrat-run/control-plane-api',
    paths: /^examples\/environment-recorded\/recordings\//,
    suite: 'packages/control-plane-api/test/environment-recorded-fixture.test.ts',
  },
  // The environment-signing fixture's module and model, run against the Scrive mock through the real dispatch (D-83).
  {
    reader: '@substrat-run/connector-scrive',
    paths: /^examples\/environment-signing\/(spec|src|public)\//,
    suite: 'connectors/scrive/test/environment-signing-fixture.test.ts',
  },
  // The connector-callbacks fixture's connectors and module, run through the control plane's webhook ingress (D-100, D-91).
  {
    reader: '@substrat-run/control-plane-api',
    paths: /^examples\/connector-callbacks\/(spec\/|src\/|package\.json$)/,
    suite: 'packages/control-plane-api/test/connector-callbacks-fixture.test.ts',
  },
  // The same app's worker entry, bundled and called as the platform calls it: it has to mount the connectors.
  {
    reader: '@substrat-run/control-plane-api',
    paths: /^examples\/connector-callbacks\/(spec\/|src\/|package\.json$)/,
    suite: 'packages/control-plane-api/test/connector-callbacks-entry.test.ts',
  },
  // The platform-host fixture's own routes and declared hosts, run through the egress gate and its fence (D-91).
  {
    reader: '@substrat-run/vertical-egress',
    paths: /^examples\/platform-host\/(src\/routes\.ts|package\.json)$/,
    suite: 'apps/vertical-egress/test/gate-attest.workerd.test.ts',
  },
  // D-88's not-billable mark: every place that judges a payer asks contracts' one rule, listed by file.
  {
    reader: '@substrat-run/contracts',
    paths: /^(packages\/control-plane-api\/src|apps\/(dashboard|dashboard\/web|builder|control-plane|console|billing)\/src|connectors\/stripe\/src)\/.*\.tsx?$/,
    suite: 'packages/contracts/test/payer-judges.test.ts',
  },
  // The platform's worker script names, held to every deployed wrangler config.
  {
    reader: '@substrat-run/contracts',
    paths: /^(apps\/[^/]+|demos\/auth-server)\/wrangler\.jsonc$/,
    suite: 'packages/contracts/test/script-names.test.ts',
  },
  // Drives the router's own worker against the adapter. The router depends on the adapter,
  // so the import cannot be declared the other way without a cycle.
  {
    reader: '@substrat-run/adapter-cloudflare',
    paths: /^apps\/router\/src\//,
    suite: 'packages/adapter-cloudflare/test/hostname-lifecycle.test.ts',
  },
  // K-72's peer parity runs on the one in-repo pair that declares peer calls, reading each
  // demo's `substrat.calls` and its emitted model: a change to either re-judges it.
  {
    reader: '@substrat-run/adapter-cloudflare',
    paths: /^demos\/(todo|notes)\/(package|model)\.json$/,
    suite: 'packages/adapter-cloudflare/test/peer-parity-todo-notes.test.ts',
  },
  // The facet-move fixture, built as a push builds it and walked through its runbook in workerd (#3466).
  {
    reader: '@substrat-run/adapter-cloudflare',
    paths: /^examples\/facet-move\/(public\/|spec\/|src\/|(model|package|tsconfig)\.json$|pick-version\.mjs$|PERMISSIONS\.md$)/,
    suite: 'packages/adapter-cloudflare/facet-move-fixture/walk.test.ts',
  },
  // Holds the scope DO to one write-counted SQL handle; the adapter's own suite runs in
  // workerd and cannot read a source file. The kernel does not depend on the adapter.
  {
    reader: '@substrat-run/kernel',
    paths: /^packages\/adapter-cloudflare\/src\/scope-do\.ts$/,
    suite: 'packages/kernel/test/carried-copy.test.ts',
  },
  // The push links the workspace kernel and adapter-sqlite into a fixture vertical's
  // node_modules, as an external vertical installs them: the push reaches the vertical's own
  // kernel at run time (#1677, #2321), so the Apache-2.0 CLI declares neither.
  {
    reader: '@substrat-run/cli',
    paths: /^packages\/(kernel|adapter-sqlite)\/src\//,
    suite: 'packages/cli/test/push-data-loss.test.ts',
  },
  // The store hop on workerd (#2207) bundles the router's store-call source. The router is a
  // worker, not a package vertical-egress can depend on. (The store entry it uploads comes
  // through declared devDependencies on control-plane-api and the CLI, so needs no row.)
  {
    reader: '@substrat-run/vertical-egress',
    paths: /^apps\/router\/src\/store-calls/,
    suite: 'apps/vertical-egress/test/store-hop.workerd.test.ts',
  },
  // A child's store from a deployed app (K-64, #2995): the router's entrypoint and the adapter's host,
  // scope object and directory object, all bundled from source, over contract-tests' typed modules.
  {
    reader: '@substrat-run/vertical-egress',
    paths: /^(apps\/router\/src\/(store-|child-store-scope|wire-version)|packages\/adapter-cloudflare\/src\/(host|scope-do|control-plane-do|route-resolver)\.ts$|packages\/contract-tests\/src\/(scope-types-module|test-operations)\.ts$)/,
    suite: 'apps/vertical-egress/test/child-store-hop.workerd.test.ts',
  },
  // The typed-host hop (#4846) bundles the router's connector-call source, which is in its worker.
  {
    reader: '@substrat-run/vertical-egress',
    paths: /^apps\/router\/src\//,
    suite: 'apps/vertical-egress/test/typed-host-hop.workerd.test.ts',
  },
  // The typed-host sweep (#4846) runs the pass on the control plane's own connector deps and switch.
  {
    reader: '@substrat-run/vertical-egress',
    paths: /^apps\/control-plane\/src\/(vertical-connectors|typed-hosts|secret-box)\.ts$/,
    suite: 'apps/vertical-egress/test/typed-host-sweep.workerd.test.ts',
  },
  // The connector-script hop (docs/rfc/connector-scripts.md) bundles the router's connector-call
  // source and the egress worker as auxiliary workers. Neither is a package the control plane can
  // depend on.
  {
    reader: '@substrat-run/control-plane',
    paths: /^apps\/(router|vertical-egress)\/src\//,
    suite: 'apps/control-plane/test/connector-script.test.ts',
  },
  // #2192: the caller-side recorder reads the egress worker's refusal mark, and the worker is
  // not a package vertical-host can depend on, so the suite reads the literal off the source.
  {
    reader: '@substrat-run/vertical-host',
    paths: /^apps\/vertical-egress\/src\/worker\.ts$/,
    suite: 'packages/vertical-host/test/outbound-calls.test.ts',
  },
  // The platform entry is bundled in workerd over the adapter's source, and the adapter and the control plane
  // depend on control-plane-api (for their own tests), so no edge selects the suites that read them back.
  // This row names one suite for the whole of the adapter's source; other suites of the package that read
  // part of it (the tombstone readers read host.ts) are selected by it too, since the reader is the package.
  {
    reader: '@substrat-run/control-plane-api',
    paths: /^packages\/adapter-cloudflare\/src\//,
    suite: 'packages/control-plane-api/test/platform-entry.workerd.test.ts',
  },
  // The source-build switches the control plane's worker reads, held to what the API names.
  {
    reader: '@substrat-run/control-plane-api',
    paths: /^apps\/control-plane\/src\/worker\.ts$/,
    suite: 'packages/control-plane-api/test/source-build-switches.test.ts',
  },
  // The bump classifier is held to a real vertical's emitted artifacts.
  {
    reader: '@substrat-run/cli',
    paths: /^demos\/ticket0\/(model|openapi)\.json$/,
    suite: 'packages/cli/test/bump.test.ts',
  },
  // The routes facet is bundled from the host's source, as the CLI's opt-in check builds it.
  {
    reader: '@substrat-run/cli',
    paths: /^packages\/vertical-host\/src\//,
    suite: 'packages/cli/test/routes-facet-optin.test.ts',
  },
  // The role-gate suite imports the control plane's project-clone and the builder's project repository by path,
  // and each pulls in its siblings (problem.ts; chats.ts, progress.ts, repositories.ts).
  {
    reader: '@substrat-run/dashboard',
    paths: /^apps\/(control-plane\/src\/(project-clone|problem)|builder\/src\/(project-repository|chats|progress|repositories))\.ts$/,
    suite: 'apps/dashboard/test/deployments-role-gate.test.ts',
  },
];

/** The packages that read one of `files` off disk (READS), sorted. */
export function readersOf(files) {
  return [...new Set(READS.filter((r) => files.some((f) => r.paths.test(f))).map((r) => r.reader))].sort();
}

// ── Passed units ────────────────────────────────────────────────────────────
//
// A unit whose every input is byte for byte one that already passed is not run again. Its key
// is a hash of all of them, read from the git tree, so it is the same key whichever run asks:
//   - the trees of its package and of everything a shard builds for it (`buildNames`: nested
//     apps, BUILD_READS), with all their workspace dependencies, declared in any group;
//   - every file a READS entry says its package reads off disk;
//   - every tracked file outside the packages that `classify` would widen on (tools/, scripts/,
//     the workflows, the lockfile, the root configs, plugin/): a change to any of them is a new
//     key for every unit, just as it runs everything in a PR;
//   - the runtime (platform, architecture, node version) and KEY_VERSION.
// It is therefore blind to exactly what the selection above is blind to: an edge no package.json
// declares and READS does not list. The scheduled run, which never skips, is the net under both.
//
// Where a key comes from is the workflow's business: a list of keys that passed, restored from
// GitHub's cache, whose scopes mean a run trusts only what passed on its own ref or its base.

/** Bump to retire every recorded pass at once, as after a change to what a key covers. */
export const KEY_VERSION = 1;

/**
 * The key of each unit (`unitsOf`'s `name`s), from data already read: `members` as
 * `[{ name, dir, deps: [workspace name] }]`, `trees` mapping a member's dir to its git tree id,
 * `files` mapping every tracked path to its blob id, and `runtime` naming what runs the tests.
 */
export function unitKeys(unitNames, { members, trees, files, runtime }) {
  const byName = new Map(members.map((m) => [m.name, m]));
  const global = [...files].filter(([path]) => !MEMBERS.test(path) && !INERT.test(path)).sort(([a], [b]) => (a < b ? -1 : 1));
  const globalDigest = createHash('sha256').update(JSON.stringify(global)).digest('hex');
  const keys = new Map();
  for (const unit of unitNames) {
    const { name } = parseUnit(unit);
    const seen = new Set();
    const queue = buildNames([name], members);
    while (queue.length > 0) {
      const next = queue.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      for (const dep of byName.get(next)?.deps ?? []) if (byName.has(dep)) queue.push(dep);
    }
    const dirs = [...seen].map((n) => byName.get(n)?.dir).filter(Boolean).sort();
    const missing = dirs.filter((d) => !trees.has(d));
    if (missing.length > 0) throw new Error(`no git tree for ${missing.join(', ')}: is it tracked?`);
    const read = READS.filter((r) => r.reader === name)
      .flatMap((r) => [...files].filter(([path]) => r.paths.test(path)))
      .sort(([a], [b]) => (a < b ? -1 : 1));
    const material = [KEY_VERSION, runtime, unit, globalDigest, dirs.map((d) => [d, trees.get(d)]), read];
    keys.set(unit, createHash('sha256').update(JSON.stringify(material)).digest('hex'));
  }
  return keys;
}

/** Whether a run may skip what passed before: never the release PR or a scheduled run. */
export function mayReusePasses(event, head) {
  if (event === 'push') return true;
  return event === 'pull_request' && !(head !== undefined && RELEASE_BRANCH.test(head));
}

/**
 * How long a recorded pass is good for. The workflow's `test` job prunes the list by the same
 * number when it saves one, but a run that records nothing saves nothing, so the age is also
 * judged here, where a pass is used.
 */
export const PASS_DAYS = 14;

/**
 * The keys in a passed-list file (`<key> <YYYY-MM-DD>` per line) recorded within PASS_DAYS of
 * `today`; none when the file does not exist. A line without a readable date is not a pass.
 */
export function readPassed(path, today = new Date()) {
  if (path === undefined || !existsSync(path)) return new Set();
  const cutoff = new Date(today.getTime() - PASS_DAYS * 86_400_000).toISOString().slice(0, 10);
  const keys = new Set();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const [key, date] = line.split(' ');
    if (/^[0-9a-f]{64}$/.test(key) && /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') && date >= cutoff) keys.add(key);
  }
  return keys;
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/**
 * `git diff` as both CLIs list changed files. `--no-renames` names a moved file at BOTH ends:
 * with rename detection on, a move out of a package lists only where it went, and a READS
 * path (or the package it left) would never be seen. `-z` because a newline-delimited list
 * C-quotes a path holding a non-ASCII byte or a double quote (`"demos/x/caf\303\251.svg"`,
 * quotes included) under git's default `core.quotePath`, and that string matches no package
 * (#3256). Read the output with `splitNames`.
 */
export const CHANGED_NAMES = ['diff', '--name-only', '--no-renames', '-z'];

/** A `-z` listing (`CHANGED_NAMES`, `ls-files -z`) as paths, spelled exactly as the tree spells them. */
export const splitNames = (out) => out.split('\0').filter(Boolean);

function workspace(filters) {
  const out = execFileSync('pnpm', ['ls', '-r', '--depth', '-1', '--json', ...filters.map((f) => `--filter=${f}`)], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const root = process.cwd();
  return JSON.parse(out)
    .filter((p) => p.path !== root)
    .map((p) => ({ name: p.name, dir: p.path.slice(root.length + 1) }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

/** What `unitKeys` reads, from HEAD's tree and each member's package.json. */
function gitInputs(all) {
  const files = new Map();
  const trees = new Map();
  for (const entry of splitNames(git('ls-tree', '-r', '-t', '-z', '--full-tree', 'HEAD'))) {
    const tab = entry.indexOf('\t');
    const [, type, id] = entry.slice(0, tab).split(' ');
    (type === 'tree' ? trees : files).set(entry.slice(tab + 1), id);
  }
  const names = new Set(all.map((p) => p.name));
  const members = all.map((p) => {
    const manifest = JSON.parse(readFileSync(join(p.dir, 'package.json'), 'utf8'));
    const declared = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((g) => Object.keys(manifest[g] ?? {}));
    return { ...p, deps: [...new Set(declared)].filter((n) => names.has(n)) };
  });
  return { members, trees, files, runtime: `${process.platform}-${process.arch}-node${process.version}` };
}

// The changesets "Version packages" PR is the last gate before `pnpm publish -r`, and its
// diff (package.json versions, CHANGELOGs) says nothing about what the release carries —
// so it runs everything, like a push to main, however small it looks.
export const RELEASE_BRANCH = /^changeset-release\//;

export function decide({ event, base, head, files, lockfile, all, selectChanged }) {
  if (event !== 'pull_request') return { everything: `a ${event} runs everything` };
  if (head !== undefined && RELEASE_BRANCH.test(head)) return { everything: `the release PR (${head}) runs everything` };
  const { widening, inMembers, lockfile: lockfileChanged } = classify(files);
  if (widening.length > 0) {
    return { everything: 'changed outside every package:', detail: widening };
  }
  const extra = [];
  if (lockfileChanged) {
    const scope = lockfile();
    if (scope.everything) return { everything: scope.everything };
    const byDir = new Map(all.map((p) => [p.dir, p]));
    for (const dir of scope.importers) {
      const p = byDir.get(dir);
      if (p) extra.push(p.name);
      // An importer that is no longer a member was removed; its directory is in the
      // diff under a package path, which the selector below already accounts for.
    }
  }
  const readers = readersOf(files);
  const selected = selectChanged([...new Set([...extra, ...readers])]);
  if (inMembers > 0 && selected.length === 0) {
    // pnpm's selector answers "nothing" for reasons other than "nothing changed" — it
    // does inside a linked git worktree, for one — and a gate that skips work must
    // never mistake the two.
    return { everything: `${inMembers} package file(s) changed but pnpm selected no package` };
  }
  return { selected, base, lockfileChanged, lockfileImporters: extra, readers };
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : argv[i + 1];
  };
  const shardArg = arg('--shard');
  const of = Number(arg('--of') ?? 1);
  const event = process.env.GITHUB_EVENT_NAME ?? 'pull_request';
  let base = arg('--base');
  if (base === undefined && event === 'pull_request') {
    const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ');
    base = parents.length === 3 ? parents[1] : undefined;
  }
  const all = workspace([]);
  let result;
  if (event === 'pull_request' && base === undefined) {
    result = { everything: 'HEAD is not a merge commit and no --base was given, so there is no base to diff' };
  } else {
    result = decide({
      event,
      base,
      head: process.env.GITHUB_HEAD_REF || undefined,
      files: event === 'pull_request' ? splitNames(git(...CHANGED_NAMES, base, 'HEAD')) : [],
      lockfile: () => lockfileScope(git('show', `${base}:${LOCKFILE}`), git('show', `HEAD:${LOCKFILE}`)),
      all,
      selectChanged: (extra) => {
        const changed = workspace([`...[${base}]`, ...extra.map((n) => `...${n}`)]);
        const names = changed.map((p) => p.name);
        const more = enclosingNames(names, all).filter((n) => !names.includes(n));
        return more.length === 0 ? changed : workspace([`...[${base}]`, ...[...extra, ...more].map((n) => `...${n}`)]);
      },
    });
  }

  const everything = 'everything' in result;
  const selection = everything ? all : result.selected;
  if (everything) {
    console.log(`scope: everything — ${result.everything}`);
    for (const d of result.detail ?? []) console.log(`  ${d}`);
  } else {
    console.log(`scope: ${selection.length} package(s) — changed against ${base}, plus their dependents:`);
    for (const p of selection) console.log(`  ${p.dir}`);
    if (result.readers.length > 0) console.log(`scope: a changed file is read off disk by: ${result.readers.join(', ')}`);
    if (result.lockfileImporters.length > 0) {
      console.log(`scope: ${LOCKFILE} changed the dependencies of: ${result.lockfileImporters.join(', ')}`);
    } else if (result.lockfileChanged) {
      console.log(`scope: ${LOCKFILE} changed, but no importer's resolved dependencies did (entries reordered only)`);
    }
  }

  const outputs = { mode: everything ? 'everything' : 'scoped' };
  if (shardArg === undefined) {
    // The checks job: a filter only when scoped, so "everything" stays today's unfiltered run.
    outputs.filters = everything ? '' : selection.map((p) => `--filter=${p.name}`).join(' ');
  } else {
    const index = Number(shardArg) - 1;
    const shards = assignShards(selection, of);
    if (!(index >= 0 && index < of)) throw new Error(`--shard ${shardArg} is outside 1..${of}`);
    for (const [i, names] of shards.entries()) console.log(`shard ${i + 1}/${of}: ${names.length} package(s)${i === index ? ' ← this job' : ''}`);
    let mine = shards[index];
    for (const name of mine) console.log(`  ${name}`);
    // `--passed <file>`: the keys that passed before (see "Passed units"). A unit holding one
    // is not tested again; the keys of the rest are handed on, for the workflow to record.
    const passedFile = arg('--passed');
    if (passedFile !== undefined) {
      const keys = unitKeys(mine, gitInputs(all));
      const reuse = mayReusePasses(event, process.env.GITHUB_HEAD_REF || undefined);
      const passed = reuse ? readPassed(passedFile) : new Set();
      const skipped = mine.filter((unit) => passed.has(keys.get(unit)));
      if (!reuse) console.log(`passed: a ${event} on ${process.env.GITHUB_HEAD_REF || 'this ref'} tests every unit again`);
      else console.log(`passed: ${skipped.length} of ${mine.length} unit(s) passed before with these exact inputs, not run again`);
      for (const unit of skipped) console.log(`  ${unit}  ${keys.get(unit).slice(0, 12)}`);
      mine = mine.filter((unit) => !passed.has(keys.get(unit)));
      outputs.keys = mine.map((unit) => keys.get(unit)).join(' ');
      // The shard's build follows what is left to test, not the whole workspace.
      if (skipped.length > 0) outputs.mode = 'scoped';
    }
    const units = mine.map(parseUnit);
    const names = [...new Set(units.map((u) => u.name))];
    outputs.count = String(mine.length);
    // What the weights say this job's tests take, in seconds: the workflow warns when the real
    // time is more than half again that, so a weight that has gone stale shows in the run.
    outputs.weight = String(mine.reduce((sum, unit) => {
      const { name, script } = parseUnit(unit);
      const dir = all.find((p) => p.name === name)?.dir;
      return sum + (WEIGHTS[script === 'test' ? dir : `${dir}#${script}`] ?? DEFAULT_WEIGHT);
    }, 0));
    // Whole packages, run by their `test` script in one `pnpm -r`.
    outputs.filters = units.filter((u) => u.script === 'test').map((u) => `--filter=${u.name}`).join(' ');
    // Parts of a split package (PARTS), each run by its own script: `<package>#<script>`.
    outputs.parts = mine.filter((unit) => parseUnit(unit).script !== 'test').join(' ');
    // Every package this shard tests any of, for the steps that prepare a package as a whole.
    outputs.package_filters = names.map((name) => `--filter=${name}`).join(' ');
    // What this shard's tests need built: its packages, their nested apps, and dependencies.
    outputs.build_filters = buildNames(names, all).map((name) => `--filter=${name}...`).join(' ');
  }
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
  } else {
    for (const [k, v] of Object.entries(outputs)) console.log(`${k}=${v}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
