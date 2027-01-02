#!/usr/bin/env node
/**
 * Bundle the platform host (RFC §6.4) into `dist/platform-host.js`: one self-contained module, minified,
 * the app's data module left external. The package's `build` runs it after `tsc`, so the file a release
 * publishes is built by the same call `tools/platform-host-builds.mts` digests, from the same tree.
 *
 * Deterministic on purpose: no timestamp, no absolute path, no environment read. Two builds of one tree
 * with one lockfile give one digest on any machine, which is the whole of what the platform trusts (vertical-host's
 * `scripts/pack-renderer.mjs` is why the docs renderer inside does not break that). A version from before that script may build
 * other bytes here than npm serves: its row is the digest npm serves, and stays trusted. The first line names
 * the package's version, so each release's bytes are its own even when no code on the host's path changed:
 * one digest is one version, and revoking it withdraws exactly that release.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The module the upload supplies beside the host; contracts' `PLATFORM_HOST_DATA_MODULE`. */
export const DATA_MODULE = './substrat-platform-host-data.txt';
export const OUT = join(HERE, 'dist', 'platform-host.js');

/** The version in this package's manifest: the one a release publishes these bytes as. */
export function manifestVersion() {
  return JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8')).version;
}

/**
 * The host's bytes and their sha256 (hex), built from `dist/module.js` and the packages it imports, for
 * `version` (the manifest's when not given).
 */
export async function bundleHost({ version = manifestVersion() } = {}) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`bundleHost: not a version: ${version}`);
  const result = await build({
    entryPoints: [join(HERE, 'dist', 'module.js')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    external: ['cloudflare:*', 'node:*', DATA_MODULE],
    minify: true,
    legalComments: 'none',
    banner: { js: `/* @substrat-run/platform-host@${version} */` },
    // Paths in the output are relative to this package, never to the machine that built it.
    absWorkingDir: HERE,
    logLevel: 'silent',
  });
  const text = result.outputFiles[0].text;
  return { text, digest: createHash('sha256').update(text, 'utf8').digest('hex') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { text, digest } = await bundleHost();
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, text);
  console.log(`platform-host: dist/platform-host.js, ${text.length} bytes, sha256 ${digest}`);
}
