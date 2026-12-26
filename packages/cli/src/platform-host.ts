/**
 * RFC §6.4 (scope-facets.md §9): a release whose main module is the platform's own host.
 *
 * With `substrat.entry.platformHost`, `substrat push` ships two modules in place of the worker build's: the
 * published `@substrat-run/platform-host` build the app pins (`dist/platform-host.js`, one self-contained
 * module), named `PLATFORM_HOST_MODULE`, and the app's declarations as the data it reads
 * (`PLATFORM_HOST_DATA_MODULE`, a Text module), made by the model-emit the app pins from the same
 * declaration `substrat entry` renders. The script then runs none of the app's code: the app's scopes and
 * its routes run in their facets, beside it.
 *
 * The platform knows a host build only by the sha256 of its bytes (`PLATFORM_HOST_BUILDS`). A build this
 * CLI has no row for is pushed all the same, and said so: it runs, and carries no mark the platform
 * gives a build it trusts.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import {
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_MODULE,
  PLATFORM_HOST_PACKAGE,
  platformHostBuildState,
  type PlatformHostBuildState,
} from '@substrat-run/contracts';
import { emitEntry, versionAt } from './entry.js';
import { workspaceRootOf } from './source-snapshot.js';

export interface PlatformHostRelease {
  /** The host and its data, as the release carries them. */
  readonly modules: readonly { name: string; content: Uint8Array; type: string }[];
  /** sha256 of the host's bytes, and what this CLI's table says of the build. */
  readonly digest: string;
  readonly state: PlatformHostBuildState | 'unknown';
  /** The `@substrat-run/platform-host` version the app pins, when its package.json could be read. */
  readonly version: string | undefined;
}

/**
 * The host the app at `dir` pins and the data it reads there. Throws, naming the remedy, when the
 * declared entry is not current or the host does not resolve from the app.
 */
export async function platformHostRelease(dirArg: string): Promise<PlatformHostRelease> {
  const dir = resolve(dirArg);
  const entry = await emitEntry(dir, { check: true });
  if (entry.code !== 0 || entry.hostData === undefined) {
    throw new Error(
      `substrat.entry.platformHost: ${entry.out} is not what the app's declarations render, so there is no host data to ship.\n` +
        '  Remedy: run `substrat entry`, commit the diff, and push again.',
    );
  }
  // Resolved as the app's own import resolves it, from its node_modules alone, through the package's
  // `exports`: never a copy NODE_PATH or a global folder would hand `require`. esbuild's resolver, because
  // it reads `exports` alike on every platform and runs none of the app's code; `import.meta.resolve` did
  // not, on Windows under vitest.
  const file = await resolveFromApp(dir, `${PLATFORM_HOST_PACKAGE}/platform-host.js`);
  if (file === null) {
    throw new Error(
      `substrat.entry.platformHost: ${PLATFORM_HOST_PACKAGE} does not resolve from ${dir}.\n` +
        `  Remedy: add ${PLATFORM_HOST_PACKAGE} to the app's dependencies, at the version of its @substrat-run/kernel, and install.`,
    );
  }
  const url = pathToFileURL(file).href;
  const content = readFileSync(file);
  const digest = createHash('sha256').update(content).digest('hex');
  const version = versionAt(url, PLATFORM_HOST_PACKAGE);
  await refuseNewerHost(dir, version, declaredRangeAt(url, PLATFORM_HOST_PACKAGE, CONTRACTS_PACKAGE));
  return {
    modules: [
      { name: PLATFORM_HOST_MODULE, content, type: 'application/javascript+module' },
      { name: PLATFORM_HOST_DATA_MODULE, content: new TextEncoder().encode(JSON.stringify(entry.hostData)), type: 'text/plain' },
    ],
    digest,
    state: platformHostBuildState(digest),
    version,
  };
}

const ADAPTER_PACKAGE = '@substrat-run/adapter-cloudflare';
const CONTRACTS_PACKAGE = '@substrat-run/contracts';

/** The packages released together at one version (`fixed` in the repository's changeset config). */
export const FIXED_GROUP: readonly string[] = [
  '@substrat-run/kernel',
  '@substrat-run/adapter-sqlite',
  '@substrat-run/adapter-cloudflare',
  '@substrat-run/contract-tests',
  '@substrat-run/control-plane-api',
  '@substrat-run/vertical-host',
  '@substrat-run/platform-host',
];

/** The `major.minor.patch` of a plain release, or null: a prerelease or build version is not judged. */
function releaseOf(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** The app's package.json, or null when it cannot be read. */
function readAppPackage(dir: string): Record<string, Record<string, string> | undefined> | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  } catch {
    return null;
  }
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/** The lockfiles, in the order a package manager is chosen by them. */
const LOCKFILE_MANAGERS: readonly [file: string, manager: 'pnpm' | 'yarn' | 'bun'][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

/**
 * The package manager the app's lockfile names: the nearest one from the app's directory up to its workspace
 * root, found as a push finds that root (`workspaceRootOf`) and never above it. An app in a workspace keeps its
 * lockfile at the root, so looking in its own directory alone would send it to `npm`.
 */
function managerOf(dir: string): 'pnpm' | 'yarn' | 'bun' | 'npm' {
  const { dir: app, root } = workspaceRootOf(dir);
  for (let at = app; ; at = dirname(at)) {
    const found = LOCKFILE_MANAGERS.find(([file]) => existsSync(join(at, file)));
    if (found) return found[1];
    if (at === root || dirname(at) === at) return 'npm';
  }
}

/**
 * The one command that raises every package of the fixed group the app declares to `version`, for the package
 * manager its lockfile names (npm without one), so that no two releases of the kernel are installed side by side.
 * When the app also declares `@substrat-run/contracts` and the range the host needs is known (`contractsRange`),
 * that is raised with them: otherwise the app is left with two contracts.
 */
export function raiseFixedGroupCommand(dir: string, version: string, contractsRange?: string): string {
  const pkg = readAppPackage(dir);
  const declares = (name: string) => DEPENDENCY_FIELDS.some((k) => pkg?.[k]?.[name] !== undefined);
  const declared = FIXED_GROUP.filter(declares);
  const names = [...new Set([...declared, ADAPTER_PACKAGE])];
  const specs = names.map((name) => `${name}@${version}`);
  const contracts = contractsRange !== undefined && declares(CONTRACTS_PACKAGE) ? [`'${CONTRACTS_PACKAGE}@${contractsRange}'`] : [];
  const all = [...specs, ...contracts].join(' ');
  const dev = declared.length > 0 && declared.every((name) => pkg?.devDependencies?.[name] !== undefined && pkg?.dependencies?.[name] === undefined) ? ' -D' : '';
  switch (managerOf(dir)) {
    case 'pnpm': return `pnpm add${dev} ${all}`;
    case 'yarn': return `yarn add${dev} ${all}`;
    case 'bun': return `bun add${dev ? ' -d' : ''} ${all}`;
    default: return `npm install${dev ? ' --save-dev' : ''} ${all}`;
  }
}

/** The range of `dep` the package `name` declares, read from the package.json above `url` that names it. */
function declaredRangeAt(url: string, name: string, dep: string): string | undefined {
  let dir = dirname(fileURLToPath(url));
  for (;;) {
    try {
      const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
      if (p.name === name) {
        const range = p.dependencies?.[dep] ?? p.peerDependencies?.[dep];
        return range !== undefined && /^[\^~>=<0-9][^\s']*$/.test(range) ? range : undefined;
      }
    } catch {
      // no readable package.json here; keep climbing
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * A platform host that is a newer minor or major than the app's own `@substrat-run/adapter-cloudflare` is
 * refused where the host is packaged: the app's scopes run the adapter it pins, beside a host of the release it
 * ships, and the two are written to be of one release. A newer patch alone passes. Not judged, never refused: an
 * app that does not resolve the adapter, one that declares it as a workspace, link, file or portal dependency (a
 * checkout, whose version is the working tree's), and a version either side does not state as a plain
 * `major.minor.patch`.
 */
async function refuseNewerHost(dir: string, hostVersion: string | undefined, contractsRange?: string): Promise<void> {
  const host = hostVersion === undefined ? null : releaseOf(hostVersion);
  if (host !== null && (await declaresCheckout(dir))) return;
  const file = host === null ? null : await resolveFromApp(dir, ADAPTER_PACKAGE);
  const adapterVersion = file === null ? undefined : versionAt(pathToFileURL(file).href, ADAPTER_PACKAGE);
  const adapter = adapterVersion === undefined ? null : releaseOf(adapterVersion);
  if (host === null || adapter === null) return;
  // Only the minor and the major are compared: the patch is not part of what the two are written to agree on.
  const newer = [0, 1].find((i) => host[i] !== adapter[i]);
  if (newer !== undefined && host[newer]! > adapter[newer]!) {
    throw new Error(
      `substrat.entry.platformHost: ${PLATFORM_HOST_PACKAGE}@${hostVersion} is a newer minor or major than the app's ${ADAPTER_PACKAGE}@${adapterVersion}.\n` +
        `  Remedy: run \`${raiseFixedGroupCommand(dir, hostVersion!, contractsRange)}\` in the app, then push again.`,
    );
  }
}

/** Whether the app's package.json declares the adapter as a checkout: a workspace, link, file or portal spec. */
async function declaresCheckout(dir: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some((k) =>
      /^(workspace|link|file|portal):/.test(pkg[k]?.[ADAPTER_PACKAGE] ?? ''),
    );
  } catch {
    return false;
  }
}

/** The file `specifier` names when imported from `dir` under the `node` and `import` conditions, or null. */
async function resolveFromApp(dir: string, specifier: string): Promise<string | null> {
  let found: string | null = null;
  await build({
    stdin: { contents: '', resolveDir: dir, loader: 'js' },
    platform: 'node',
    format: 'esm',
    write: false,
    nodePaths: [],
    logLevel: 'silent',
    plugins: [{
      name: 'substrat-resolve-from-app',
      setup(b) {
        b.onStart(async () => {
          const r = await b.resolve(specifier, { kind: 'import-statement', resolveDir: dir });
          found = r.errors.length === 0 && r.path !== '' && !r.external ? r.path : null;
        });
      },
    }],
  });
  return found;
}

/** The line `substrat push` prints for the host it packaged. */
export function formatPlatformHost(host: PlatformHostRelease): string {
  const which = `${PLATFORM_HOST_PACKAGE}${host.version ? `@${host.version}` : ''} (sha256 ${host.digest.slice(0, 12)}…)`;
  if (host.state === 'trusted') return `packaged the platform's host, ${which}, a build the platform trusts`;
  const why = host.state === 'revoked' ? 'a build the platform has revoked' : 'a build this CLI does not know the platform published';
  return `packaged the platform's host, ${which}: ${why}. It runs, and its calls carry no mark the platform gives a build it trusts`;
}
