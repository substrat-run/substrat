#!/usr/bin/env tsx
/**
 * The platform host builds the platform trusts (RFC §6.4): `PLATFORM_HOST_BUILDS` in
 * `packages/contracts/src/platform-host-builds.ts`, one row per published build of
 * `@substrat-run/platform-host`'s `dist/platform-host.js`, by its sha256.
 *
 *   pnpm lint:platform-host-builds --check            every row well formed, no digest or version twice
 *   pnpm lint:platform-host-builds --base <ref>       and against the merge-base of <ref> and HEAD (a main
 *                                                     that moved on is not charged to the branch): rows only appended, a
 *                                                     row never changed but trusted → revoked, a revoked
 *                                                     row never trusted again, and a new row only for the
 *                                                     package's current version, with the digest this
 *                                                     tree builds (so the Version PR records what publishes)
 *   pnpm platform-host:record                         build the host and append the current version's row
 *                                                     (run by `pnpm version-packages`; a no-op when the
 *                                                     version has one)
 *   pnpm lint:platform-host-builds --registry         each row's version as npm serves it has the row's
 *                                                     digest (post-release and weekly, scaffold.yml)
 *
 * The rows are JSON, one object to a line between the two marker comments, so a person revokes one by
 * editing its line, and this tool reads them without evaluating TypeScript.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseCommit } from './export-schema-diff.mts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TABLE = 'packages/contracts/src/platform-host-builds.ts';
const PACKAGE_DIR = 'packages/platform-host';
const START = '// platform-host-builds: rows';
const END = '// platform-host-builds: end';

export interface Row {
  digest: string;
  version: string;
  state: 'trusted' | 'revoked';
  revoked?: { on: string; reason: string };
}

const DIGEST = /^[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The oldest host each of these takes: the egress gate (D-91), and a script turned to the end form (scope-facets.md §7). */
export const FLOORS = ['EGRESS_GATE_HOST_FLOOR', 'MOVED_APP_HOST_FLOOR'] as const;
/** A floor as a table's source states it, or null for one without. */
export const floorOf = (source: string, floor: (typeof FLOORS)[number]): string | null => new RegExp(`${floor} = '(\\d+\\.\\d+\\.\\d+)'`).exec(source)?.[1] ?? null;

/** A floor may only rise: an older host lacks what it is the first to have. */
export function floorProblems(base: string, head: string): string[] {
  return FLOORS.flatMap((floor) => {
    const [was, is] = [floorOf(base, floor), floorOf(head, floor)];
    if (is === null) return [`${TABLE}: ${floor} is missing, or is not one version`];
    return was !== null && was.localeCompare(is, 'en', { numeric: true }) > 0 ? [`${floor} was lowered from ${was} to ${is}`] : [];
  });
}

/** The rows a table's source holds, or a problem naming the line that is not a row. */
export function parseRows(source: string): { rows: Row[]; problems: string[] } {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.trim() === START);
  const end = lines.findIndex((l) => l.trim() === END);
  if (start < 0 || end < start) return { rows: [], problems: [`${TABLE}: the markers '${START}' and '${END}' are missing or out of order`] };
  const rows: Row[] = [];
  const problems: string[] = [];
  for (let i = start + 1; i < end; i++) {
    const text = lines[i]!.trim().replace(/,$/, '');
    if (text === '') continue;
    let row: unknown;
    try {
      row = JSON.parse(text);
    } catch {
      problems.push(`line ${i + 1}: not one JSON object: ${text}`);
      continue;
    }
    const why = rowProblem(row);
    if (why !== null) problems.push(`line ${i + 1}: ${why}`);
    else rows.push(row as Row);
  }
  const seen = (key: 'digest' | 'version') => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r[key], (counts.get(r[key]) ?? 0) + 1);
    for (const [v, n] of counts) if (n > 1) problems.push(`the ${key} ${v} is in ${n} rows`);
  };
  seen('digest');
  seen('version');
  return { rows, problems };
}

function rowProblem(row: unknown): string | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return 'a row is an object';
  const { digest, version, state, revoked, ...rest } = row as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return `unknown keys: ${Object.keys(rest).join(', ')}`;
  if (typeof digest !== 'string' || !DIGEST.test(digest)) return 'digest is a sha256 in lowercase hex';
  if (typeof version !== 'string' || !VERSION.test(version)) return 'version is a semver version';
  if (state === 'trusted') return revoked === undefined ? null : 'a trusted row carries no revoked';
  if (state !== 'revoked') return "state is 'trusted' or 'revoked'";
  if (typeof revoked !== 'object' || revoked === null) return 'a revoked row says when and why: revoked: { on, reason }';
  const { on, reason, ...more } = revoked as Record<string, unknown>;
  if (Object.keys(more).length > 0) return `unknown keys in revoked: ${Object.keys(more).join(', ')}`;
  if (typeof on !== 'string' || !DAY.test(on)) return 'revoked.on is a date, YYYY-MM-DD';
  if (typeof reason !== 'string' || reason.trim().length < 10) return 'revoked.reason says why, in words';
  return null;
}

/**
 * The head's rows against the base's: base rows kept, in order, each unchanged but trusted → revoked;
 * new rows only after them, each for `version` with the digest `built()` answers (asked only when a row is new).
 */
export function baseProblems(base: Row[], head: Row[], version: string, built: () => string): string[] {
  const problems: string[] = [];
  base.forEach((b, i) => {
    const h = head[i];
    if (h === undefined || h.digest !== b.digest) {
      problems.push(`the row for ${b.version} (${b.digest.slice(0, 12)}…) was removed or moved: rows are only appended`);
      return;
    }
    if (h.version !== b.version) problems.push(`the row ${b.digest.slice(0, 12)}… changed its version from ${b.version} to ${h.version}`);
    if (b.state === 'revoked' && h.state !== 'revoked') problems.push(`the build ${b.version} was revoked, and a revoked build is never trusted again`);
    if (b.state === 'revoked' && JSON.stringify(h.revoked) !== JSON.stringify(b.revoked)) problems.push(`the revocation of ${b.version} changed`);
  });
  const added = head.slice(base.length);
  if (added.length > 1) problems.push(`${added.length} rows were added: a change adds one, the version it releases`);
  for (const a of added) {
    if (a.state !== 'trusted') problems.push(`the new row for ${a.version} is trusted when it is added`);
    if (a.version !== version) problems.push(`a new row is for the version this tree releases (${version}), not ${a.version}`);
    else {
      const digest = built();
      if (a.digest !== digest) problems.push(`the new row for ${a.version} says ${a.digest}, and this tree builds ${digest}`);
    }
  }
  return problems;
}

/** The table's source with `row` appended before the end marker. */
export function appendRow(source: string, row: Row): string {
  const lines = source.split('\n');
  const end = lines.findIndex((l) => l.trim() === END);
  const indent = lines[end]!.match(/^\s*/)![0];
  lines.splice(end, 0, `${indent}${JSON.stringify(row)},`);
  return lines.join('\n');
}

/**
 * The release step: the table with `version`'s row appended, the digest `build(version)` answers. A version
 * that has its row already is left alone. Since the bytes name their version, a new version never repeats
 * an earlier digest; if it ever did, the table would refuse it, and that is reported rather than written.
 */
export async function recordRow(
  source: string,
  version: string,
  build: (version: string) => Promise<string>,
): Promise<{ source: string; message: string } | { problems: string[] }> {
  const { rows, problems } = parseRows(source);
  if (problems.length > 0) return { problems };
  if (rows.some((r) => r.version === version)) return { source, message: `${version} has its row already` };
  const digest = await build(version);
  const other = rows.find((r) => r.digest === digest);
  if (other !== undefined) return { problems: [`this tree builds ${digest} for ${version}, already recorded as ${other.version}`] };
  return { source: appendRow(source, { digest, version, state: 'trusted' }), message: `recorded ${version} as ${digest}` };
}

function currentVersion(): string {
  return (JSON.parse(readFileSync(join(ROOT, PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string }).version;
}

async function builtDigest(version?: string): Promise<string> {
  // The package's own bundler, from its `dist/module.js`: the build the release runs before publishing.
  execFileSync('pnpm', ['--filter', '@substrat-run/platform-host', 'exec', 'tsc', '-p', 'tsconfig.json'], { cwd: ROOT, stdio: 'inherit' });
  return (await bundledDigest(version)).digest;
}

/** The host's digest for `version` from the `dist/module.js` already built. */
export async function bundledDigest(version?: string): Promise<{ digest: string; text: string }> {
  const { bundleHost } = (await import(join(ROOT, PACKAGE_DIR, 'build-host.mjs'))) as {
    bundleHost: (o?: { version?: string }) => Promise<{ digest: string; text: string }>;
  };
  return bundleHost(version === undefined ? {} : { version });
}

function servedDigest(version: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'platform-host-'));
  try {
    let file: string;
    try {
      file = execFileSync('npm', ['pack', `@substrat-run/platform-host@${version}`, '--pack-destination', dir, '--silent'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').pop()!;
    } catch {
      return null;
    }
    const text = execFileSync('tar', ['-xzOf', join(dir, file), 'package/dist/platform-host.js'], { maxBuffer: 64 * 1024 * 1024 });
    return createHash('sha256').update(text).digest('hex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The table at the merge-base of `ref` and HEAD, not at `ref`: a branch is judged against the main it
 * left, so a row a release added to main after this branch left it is never read as one this branch
 * removed (#5393 failed on the Version PR's row that way). A row this branch really removes or edits is
 * in the merge-base, so it is still refused. `root` is where git runs.
 */
export function baseSource(ref: string, root: string = ROOT): string {
  let commit: string;
  try {
    commit = baseCommit(ref, root, 'without it no row the base trusts could be held');
  } catch (e) {
    console.error(`platform-host-builds: cannot run — ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  try {
    return execFileSync('git', ['show', `${commit}:${TABLE}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    // A table the base has not got yet has no rows to keep; any other failure is the base missing.
    const err = String((e as { stderr?: unknown }).stderr ?? e);
    if (/exists on disk, but not in|does not exist in/.test(err)) return `${START}\n${END}\n`;
    console.error(`platform-host-builds: cannot read ${TABLE} at ${ref}: ${err.trim()}`);
    process.exit(2);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const source = readFileSync(join(ROOT, TABLE), 'utf8');
  const { rows, problems } = parseRows(source);
  const fail = (lines: string[]): void => {
    if (lines.length === 0) return;
    for (const l of lines) console.error(`platform-host-builds: ${l}`);
    process.exit(1);
  };
  fail(problems);

  if (args.includes('--record')) {
    const out = await recordRow(source, currentVersion(), builtDigest);
    if ('problems' in out) return fail(out.problems);
    if (out.source !== source) writeFileSync(join(ROOT, TABLE), out.source);
    console.log(`platform-host-builds: ${out.message}`);
    return;
  }

  const at = args.indexOf('--base');
  if (at >= 0) {
    const ref = args[at + 1];
    if (ref === undefined) return fail(['--base needs a ref']);
    const before = baseSource(ref!);
    fail(floorProblems(before, source));
    const base = parseRows(before);
    fail(base.problems.map((p) => `at ${ref}: ${p}`));
    let digest: string | undefined;
    const version = currentVersion();
    const needsBuild = rows.slice(base.rows.length).some((r) => r.version === version);
    if (needsBuild) digest = await builtDigest();
    fail(baseProblems(base.rows, rows, version, () => digest!));
  }

  if (args.includes('--registry')) {
    const off: string[] = [];
    for (const r of rows) {
      const served = servedDigest(r.version);
      if (served === null) console.log(`platform-host-builds: ${r.version} is not on npm yet`);
      else if (served !== r.digest) off.push(`npm serves ${r.version} as ${served}, and the row says ${r.digest}`);
    }
    fail(off);
  }
  console.log(`platform-host-builds: ${rows.length} build(s), ${rows.filter((r) => r.state === 'revoked').length} revoked`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
