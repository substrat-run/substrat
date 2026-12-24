#!/usr/bin/env node
/**
 * Bundle the platform host (RFC §6.4) into `dist/platform-host.js`: one self-contained module, minified,
 * the app's data module left external. The package's `build` runs it after `tsc`, so the file a release
 * publishes is built by the same call `tools/platform-host-builds.mts` digests, from the same tree.
 *
 * Deterministic on purpose: no timestamp, no absolute path, no environment read. Two builds of one tree
 * with one lockfile give one digest, which is the whole of what the platform trusts.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The module the upload supplies beside the host; contracts' `PLATFORM_HOST_DATA_MODULE`. */
export const DATA_MODULE = './substrat-platform-host-data.txt';
export const OUT = join(HERE, 'dist', 'platform-host.js');

/** The host's bytes and their sha256 (hex), built from `dist/module.js` and the packages it imports. */
export async function bundleHost() {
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
