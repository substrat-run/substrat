/**
 * The zero-import subpaths (#1998): the kernel's, and the contracts ones the platform's entry
 * reaches. They exist for one reason: the platform's entry bundles them in front of every
 * deployed vertical (#1893), and either package root would bring contracts' schemas, and
 * zod, with it. So a subpath module imports nothing at run time but another subpath module
 * of its own package. Its type imports are erased; anything else would land in every
 * vertical's upload.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Each subpath of a package as `[package-relative subpath, absolute source file]`. */
function subpathsOf(pkgDir: string): (readonly [string, string])[] {
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
    exports: Record<string, { default: string }>;
  };
  return Object.entries(pkg.exports)
    .filter(([path]) => path !== '.')
    .map(([path, entry]) => [path, join(pkgDir, entry.default.replace(/^\.\/dist\/(.*)\.js$/, 'src/$1.ts'))] as const);
}

/**
 * The one kernel subpath held to nothing above, by name: `./testing` (#1835) mints operations for
 * the contract suites. No entry bundles it — boundary-lint R2 refuses its import from module code —
 * so what it imports reaches a test runner and never an upload.
 */
const TEST_ONLY = new Set(['./testing']);

/**
 * The kernel subpath bundled somewhere other than the entry, by name: `./container-pass` (D-85,
 * #3752) is what a container-placed job's pass imports. `substrat push` bundles it into the pass,
 * which runs in Node inside the container, never in front of a vertical, so what it imports lands
 * in a pass bundle and not in an upload's entry.
 */
const NOT_IN_ENTRY = new Set(['./container-pass']);

/**
 * The contracts subpaths held to nothing above, by name: `./assistant-stream` (#2304) is the
 * assistant's stream schema, and `./assistant-turn` what the hosts answering on it share, both
 * subpaths because they are experimental, not because an entry bundles them. They are zod schemas
 * and what is built on them, so they cannot be import-free, and the platform entry (invocation
 * logging and the scope sweeper) has no use for them. Should the entry ever import one, the
 * re-emitted entry would carry zod, in the diff `lint:platform-entry --check` makes a PR show.
 */
const CONTRACTS_NOT_IN_ENTRY = new Set(['./assistant-stream', './assistant-turn']);

const KERNEL = subpathsOf(join(import.meta.dirname, '..')).filter(([path]) => !TEST_ONLY.has(path) && !NOT_IN_ENTRY.has(path));
const CONTRACTS = subpathsOf(join(import.meta.dirname, '../../contracts')).filter(([path]) => !CONTRACTS_NOT_IN_ENTRY.has(path));

/** The specifiers a module imports at run time: every `import`/`export … from` that is not type-only. */
function runtimeImports(source: string): string[] {
  const statements = source.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+['"]([^'"]+)['"]/gms);
  const bare = source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm);
  return [
    ...[...statements].filter(([, , type]) => !type).map(([, , , spec]) => spec!),
    ...[...bare].map(([, spec]) => spec!),
  ];
}

/**
 * A module's runtime imports that are NOT another subpath module of the same package — or, for
 * the kernel, one of contracts' subpaths below (#2762: the invocation line takes the entity-type
 * grammar the router and the reader share). Those are held to importing nothing by this same
 * file, and the entry bundles them already, so reaching one adds no schema and no zod.
 */
function strayImports(
  file: string,
  siblings: readonly (readonly [string, string])[],
  contracts: readonly (readonly [string, string])[] = [],
): string[] {
  const allowed = new Set(siblings.map(([, f]) => normalize(f)));
  const fromContracts = new Set(contracts.map(([path]) => `@substrat-run/contracts${path.slice(1)}`));
  return runtimeImports(readFileSync(file, 'utf8')).filter(
    (spec) =>
      !fromContracts.has(spec) &&
      !(spec.startsWith('.') && allowed.has(normalize(join(dirname(file), spec.replace(/\.js$/, '.ts'))))),
  );
}

describe('zero-import subpaths (#1998)', () => {
  it('the kernel has the two the platform entry reaches and the alarm rule, contracts the seventeen', () => {
    // `./alarm`: the rule an object's alarm is set by, imported by the adapter's objects. The platform entry does
    // not reach it today; held to importing nothing all the same, so it may be bundled wherever an alarm is set.
    expect(KERNEL.map(([path]) => path).sort()).toEqual(['./alarm', './invocation-line', './ulid']);
    // And the exemption names a subpath that exists, so it cannot outlive what it exempts.
    const all = subpathsOf(join(import.meta.dirname, '..')).map(([path]) => path);
    expect([...TEST_ONLY, ...NOT_IN_ENTRY].filter((path) => !all.includes(path))).toEqual([]);
    expect(CONTRACTS.map(([path]) => path).sort()).toEqual([
      './auth-diagnostics',
      './connector-attachment-limits',
      // #3476: the platform's egress deny list, which a gate bundles without the rest of contracts.
      './egress-deny',
      // #3476 M3: the egress gate the emitter packages, and the zod-free matcher it imports.
      './egress-gate',
      './invocation-record',
      './outbound-match',
      // A path in every form a router could read it, which routes-dispatch and wire-signing both judge by.
      './path-forms',
      // A path in one normal form, which the invocation log in the platform entry bundles alone.
      './path-normal-form',
      // RFC §6.4: the platform host builds the platform trusts, which the egress fence bundles alone.
      './platform-host-builds',
      './public-read',
      // #3708: the router's geo codes, whose normaliser wire-signing's unsigned-header list checks with.
      './routed-geo',
      // 25d A: the dispatch to an app's routes facet, which the platform's routes module bundles alone.
      './routes-dispatch',
      './scope-store-envelope',
      // K-67: the person actor and the session rule, which a store driver bundles alone.
      './store-actor',
      // D-70: the release digest, which the supervised store entry bundles to re-hash a driver's bytes.
      './store-release-digest',
      './trace-sink',
      './wire-auth',
      './wire-headers',
      './wire-signing',
      // The table the control plane reads bundles with, which must be in none of them (the root's list is not derived from it).
      './wire-up-calls',
    ]);
    const allContracts = subpathsOf(join(import.meta.dirname, '../../contracts')).map(([path]) => path);
    expect([...CONTRACTS_NOT_IN_ENTRY].filter((path) => !allContracts.includes(path))).toEqual([]);
  });

  it.each(KERNEL)('kernel %s imports nothing at run time', (_, file) => {
    expect(strayImports(file, KERNEL, CONTRACTS)).toEqual([]);
  });

  it.each(CONTRACTS)('contracts %s imports nothing at run time but a sibling subpath', (_, file) => {
    expect(strayImports(file, CONTRACTS)).toEqual([]);
  });

  it('its positive twins: a sibling import is seen and allowed, and a root import is seen and refused', () => {
    const wireAuth = CONTRACTS.find(([path]) => path === './wire-auth')![1];
    expect(runtimeImports(readFileSync(wireAuth, 'utf8'))).toEqual(['./wire-headers.js']);
    const index = join(import.meta.dirname, '../src/index.ts');
    expect(strayImports(index, KERNEL, CONTRACTS).length).toBeGreaterThan(0);
    // A contracts subpath is seen and admitted from the kernel's line.
    const line = KERNEL.find(([path]) => path === './invocation-line')![1];
    expect(runtimeImports(readFileSync(line, 'utf8'))).toContain('@substrat-run/contracts/invocation-record');
  });
});
