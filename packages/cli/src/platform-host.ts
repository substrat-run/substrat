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
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLATFORM_HOST_DATA_MODULE,
  PLATFORM_HOST_MODULE,
  PLATFORM_HOST_PACKAGE,
  platformHostBuildState,
  type PlatformHostBuildState,
} from '@substrat-run/contracts';
import { emitEntry, versionAt } from './entry.js';
import { importBundledAsData } from './push.js';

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
  // Resolved as the app's own import resolves it, from its node_modules alone: never a copy NODE_PATH or a
  // global folder would hand `require`. The specifier is spelled through `q` so `lint:deps`, which reads
  // text, does not count it as this CLI's dependency: it is the app's.
  const q = JSON.stringify;
  const { url } = await importBundledAsData<{ url: string | null }>(
    dir,
    'platform-host',
    `export const url = (() => { try { return import.meta.resolve(${q(`${PLATFORM_HOST_PACKAGE}/platform-host.js`)}); } catch { return null; } })();\n`,
  );
  if (url === null || !url.startsWith('file:')) {
    throw new Error(
      `substrat.entry.platformHost: ${PLATFORM_HOST_PACKAGE} does not resolve from ${dir}.\n` +
        `  Remedy: add ${PLATFORM_HOST_PACKAGE} to the app's dependencies, at the version of its @substrat-run/kernel, and install.`,
    );
  }
  const file = fileURLToPath(url);
  const content = readFileSync(file);
  const digest = createHash('sha256').update(content).digest('hex');
  const version = versionAt(url, PLATFORM_HOST_PACKAGE);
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

/** The line `substrat push` prints for the host it packaged. */
export function formatPlatformHost(host: PlatformHostRelease): string {
  const which = `${PLATFORM_HOST_PACKAGE}${host.version ? `@${host.version}` : ''} (sha256 ${host.digest.slice(0, 12)}…)`;
  if (host.state === 'trusted') return `packaged the platform's host, ${which}, a build the platform trusts`;
  const why = host.state === 'revoked' ? 'a build the platform has revoked' : 'a build this CLI does not know the platform published';
  return `packaged the platform's host, ${which}: ${why}. It runs, and its calls carry no mark the platform gives a build it trusts`;
}
