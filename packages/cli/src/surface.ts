/**
 * `substrat surface [dir] [--check]` — a vertical's reviewed surface, re-emitted from its source:
 * `model.json`, `openapi.json` and `PERMISSIONS.md` (D-76, #3623).
 *
 * The same check is what the platform's build runs on every release (`checkSurface`, called by
 * the builder's build runner before the release is assembled), so this command is both the local
 * answer to "would the platform take this?" and the fix it names when it does not.
 *
 * ## What renders each file, and at which version
 *
 * - `model.json` is the vertical's own `emitModel(...)` export, from the first of `spec/model.ts`,
 *   `src/model.ts`, `src/entities.ts` that exists (the order `tools/model-diff.mts` reads), written
 *   as two-space JSON with a final newline.
 * - `openapi.json` is the vertical's own `API_DOCUMENT` export from `src/api.ts`, written the same.
 * - `PERMISSIONS.md` is `renderPermissionsMd` from the VERTICAL's own `@substrat-run/model-emit`,
 *   imported where the vertical resolves it, as `substrat entry` does. Its output is a function of
 *   that version, so the version the vertical pinned decides it. A vertical that declares a
 *   permission surface and whose model-emit predates the renderer (before `RENDERER_SINCE`), or
 *   that pins none, cannot have the file held to its source, so it is refused with the one fix
 *   that makes it judgeable: pin a model-emit that renders it, then re-emit. Rendering it with the
 *   platform's own copy instead would refuse every app the day the platform's renderer moved.
 *
 * The two JSON files carry no renderer version: their content is what the vertical's own pinned
 * packages compute, and the serialisation has not changed since the files were introduced.
 *
 * ## What is judged
 *
 * A file the source emits and the revision carries is compared byte for byte, a CRLF checkout read
 * as LF (git's own conversion, not a difference in the file). One more spelling is read past: the
 * vertical's zod decides whether a union of plain types is written `anyOf` or `type: [...]`
 * (`oneSchemaShape`), so a lockfile that moved zod does not refuse a file that says the same thing.
 * A file the source declares and the
 * revision does not carry is refused, as D-76 counts it: a difference from what re-emitting gives.
 * It is refused without being re-emitted, so the refusal names the missing file rather than
 * whatever stops its source loading. A file the revision carries and nothing in the source emits
 * (an `openapi.json` beside no `src/api.ts`) is refused too: it describes a surface the code does
 * not have. A file the source does not declare and the revision does not carry is not judged.
 *
 * Exit codes follow the repo tools: 0 = written or clean, 1 = a file differs (`--check`), 2 = the
 * surface cannot be re-emitted (a thrown `CannotRun`, naming the remedy).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { oneSchemaShape } from '@substrat-run/contracts';
import { ARTIFACT_FILES, CannotRun } from './changeset.js';
import { importBundledAsData } from './push.js';

const MODEL_EMIT = '@substrat-run/model-emit';
/**
 * The first `@substrat-run/model-emit` that exports `renderPermissionsMd` (#3632). A vertical
 * pinning an older one is told to move to at least this; the release carrying #3632 publishes it.
 */
export const RENDERER_SINCE = '0.14.0';

/** Where a vertical declares its entities, in the order `tools/model-diff.mts` prefers. */
export const MODEL_SOURCES = ['spec/model.ts', 'src/model.ts', 'src/entities.ts'] as const;
/** Where a vertical that has opted into the API catalog exports its document. */
export const API_SOURCE = 'src/api.ts';

export const SURFACE_FILES = [ARTIFACT_FILES.model, ARTIFACT_FILES.openapi, ARTIFACT_FILES.permissions] as const;
export type SurfaceFile = (typeof SURFACE_FILES)[number];

/** The repository's own command for each file, for a package of this repository. */
const REPO_COMMAND: Record<SurfaceFile, string> = {
  'model.json': 'pnpm lint:model',
  'openapi.json': 'pnpm lint:api',
  'PERMISSIONS.md': 'pnpm lint:permissions',
};

/** What re-emitting one file gave. */
export type Emitted =
  /** The source emits it: `content` is the file, `source` what it was emitted from. */
  | { readonly file: SurfaceFile; readonly content: string; readonly source: string }
  /** The source declares nothing this file describes. `source` is where it would. */
  | { readonly file: SurfaceFile; readonly none: true; readonly source: string }
  /** The source declares it, and the vertical pins no renderer for it: refused, `unjudged` says how to pin one. */
  | { readonly file: SurfaceFile; readonly unjudged: string };

export type SurfaceStatus = 'clean' | 'differs' | 'stray' | 'absent' | 'unjudged' | 'none';

export interface SurfaceVerdict {
  readonly file: SurfaceFile;
  readonly status: SurfaceStatus;
  /** One sentence: why this file was not judged, or what refused it. */
  readonly note?: string;
  /** `differs`: the first line that is not the same, 1-based, and both sides of it. */
  readonly line?: number;
  readonly committed?: string | null;
  readonly emitted?: string | null;
}

export interface SurfaceReport {
  readonly verdicts: readonly SurfaceVerdict[];
  /** Any verdict but `clean` or `none` (`REFUSING`): the release is refused. */
  readonly refused: boolean;
  /** The package name, which decides the repository fix command. */
  readonly pkg: string | undefined;
}

interface Pkg {
  name?: string;
  substrat?: { permissions?: unknown; ownerGrants?: unknown };
}

/** The part of the vertical's model-emit this calls. Typed here, never imported. */
interface SurfaceEmitter {
  renderPermissionsMd?: (input: { pkg: string | undefined; entry: string; permissions: unknown; ownerGrants?: unknown; name?: string }) => string;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const q = (s: string): string => JSON.stringify(s);

/** The version in the package.json above `url`, the resolved entry of `name`. */
function versionAt(url: string, name: string): string | undefined {
  let dir = dirname(fileURLToPath(url));
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const p = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string; version?: string };
        if (p.name === name) return p.version;
      } catch {
        // an unreadable package.json on the way up is not this package's; keep climbing
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/** A module of the vertical, imported as data the way a push imports its permission entry. */
async function importSource(dir: string, rel: string): Promise<Record<string, unknown>> {
  try {
    return await importBundledAsData<Record<string, unknown>>(dir, 'surface-input', `export * from ${q(`./${rel}`)};\n`);
  } catch (e) {
    throw new CannotRun(
      `${rel} could not be imported — ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}\n` +
        '  The surface is not stale, it is unreadable: re-emitting cannot fix that. Fix the module so it loads.',
    );
  }
}

/** The single export shaped like an emitted model: `{ entities: { <name>: { table, fields } } }`. */
function emittedModelIn(mod: Record<string, unknown>, source: string): unknown {
  const found = Object.values(mod).filter((value) => {
    if (!value || typeof value !== 'object') return false;
    const entities = (value as { entities?: unknown }).entities;
    if (!entities || typeof entities !== 'object') return false;
    const rows = Object.values(entities);
    return rows.length > 0 && rows.every((e) => !!e && typeof e === 'object' && typeof (e as { table?: unknown }).table === 'string' && 'fields' in e);
  });
  if (found.length !== 1) {
    throw new CannotRun(
      `${source} exports ${found.length} emitted models, expected exactly 1: an \`emitModel(...)\` result ` +
        'whose `entities` holds at least one `{ table, fields }`.',
    );
  }
  return found[0];
}

async function emitModelJson(dir: string): Promise<Emitted> {
  const source = MODEL_SOURCES.find((s) => existsSync(join(dir, s)));
  if (!source) return { file: 'model.json', none: true, source: MODEL_SOURCES.join(', ') };
  return { file: 'model.json', content: json(emittedModelIn(await importSource(dir, source), source)), source };
}

async function emitOpenApiJson(dir: string): Promise<Emitted> {
  if (!existsSync(join(dir, API_SOURCE))) return { file: 'openapi.json', none: true, source: API_SOURCE };
  const doc = (await importSource(dir, API_SOURCE)).API_DOCUMENT as Record<string, unknown> | undefined;
  if (!doc || doc.openapi !== '3.1.0') {
    throw new CannotRun(`${API_SOURCE} exports no API_DOCUMENT (an OpenAPI 3.1 document, the buildOpenApiDocument(...) result).`);
  }
  return { file: 'openapi.json', content: json(doc), source: API_SOURCE };
}

/** Read only the contiguous table in the renderer's numbered uses section. */
function renderedUseRows(content: string): Set<string> {
  const lines = content.split(/\r?\n/);
  const rows = new Set<string>();
  const start = lines.findIndex((line) => /^## \d+\. Used through a binding(?: —|$)/.test(line));
  if (start < 0) return rows;
  for (let i = start + 1; i < lines.length && !lines[i]!.startsWith('#'); i++) {
    if (lines[i] !== '| Contract | Declared by | Acts as | Personal data |' || lines[i + 1] !== '| --- | --- | --- | --- |') continue;
    for (let j = i + 2; lines[j]?.startsWith('|'); j++) rows.add(lines[j]!);
    break;
  }
  return rows;
}

async function emitPermissionsMd(dir: string, pkg: Pkg): Promise<Emitted> {
  const entry = pkg.substrat?.permissions;
  if (entry === undefined || entry === null) return { file: 'PERMISSIONS.md', none: true, source: 'package.json substrat.permissions' };
  if (typeof entry !== 'string' || entry.trim() === '') {
    throw new CannotRun(`package.json declares \`substrat.permissions\` as ${JSON.stringify(entry)}, not a path to the module exporting \`definePermissions(...)\`.`);
  }
  // The renderer is the vertical's own model-emit, resolved from its node_modules (D-76).
  const emitter = await importBundledAsData<{ emit: SurfaceEmitter | null; url: string | null }>(
    dir,
    'surface-emitter',
    `let emit = null;\n` +
      `try { emit = await import(${q(MODEL_EMIT)}); } catch {}\n` +
      `export { emit };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(MODEL_EMIT)}); } catch { return null; } })();\n`,
  );
  const version = emitter.url ? versionAt(emitter.url, MODEL_EMIT) : undefined;
  const render = emitter.emit?.renderPermissionsMd;
  if (typeof render !== 'function') {
    return {
      file: 'PERMISSIONS.md',
      unjudged:
        (emitter.emit
          ? `the ${MODEL_EMIT}${version ? ` ${version}` : ''} this app pins has no PERMISSIONS.md renderer (renderPermissionsMd, since ${RENDERER_SINCE})`
          : `this app pins no ${MODEL_EMIT}, so nothing renders PERMISSIONS.md at a version it chose`) +
        ': the file cannot be held to its source',
    };
  }
  const permissions = (await importSource(dir, entry.replace(/^\.\//, ''))).permissions;
  try {
    const content = render({ pkg: pkg.name, entry, permissions, ownerGrants: pkg.substrat?.ownerGrants });
    // D-89 Q3: an older renderer drops the uses section, so a use widened to act as the person, or to
    // receive personal data, would be missing from the very diff that has to show it.
    type Use = { contract: string; as?: string; personalData?: boolean };
    const modules = (permissions as { modules?: { manifest?: { id: string; uses?: Use[] } }[] } | undefined)?.modules ?? [];
    const widened = modules.flatMap(({ manifest }) => (manifest?.uses ?? [])
      .filter((u) => u.as === 'person' || u.personalData === true)
      .map((u) => `| \`${u.contract}\` | \`${manifest!.id}\` | ${u.as === 'person' ? '**the person**' : 'the app'} | ${u.personalData ? '**received**' : 'withheld'} |`));
    const rows = widened.length ? renderedUseRows(content) : new Set<string>();
    if (widened.some((row) => !rows.has(row))) {
      throw new CannotRun(
        `the ${MODEL_EMIT}${version ? ` ${version}` : ''} this app pins does not render the contracts its modules use, and one acts as the person or receives personal data.\n` +
          '  Remedy: upgrade it to a release that renders them, so the permission diff shows it.',
      );
    }
    return { file: 'PERMISSIONS.md', content, source: entry };
  } catch (e) {
    // The renderer's refusal is written for the author; anything else is a fault to surface as is.
    if (e instanceof Error && e.name === 'PermissionsEmitError') throw new CannotRun(e.message);
    throw e;
  }
}

function readPkg(dir: string): Pkg {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new CannotRun(`no package.json under ${dir} — run this from the app's directory, or name it (\`substrat surface <dir>\`).`);
  }
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf8')) as Pkg;
  } catch (e) {
    throw new CannotRun(`${pkgPath} is not valid JSON: ${(e as Error).message}`);
  }
}

const EMITTERS: Record<SurfaceFile, (dir: string, pkg: Pkg) => Promise<Emitted>> = {
  'model.json': (dir) => emitModelJson(dir),
  'openapi.json': (dir) => emitOpenApiJson(dir),
  'PERMISSIONS.md': (dir, pkg) => emitPermissionsMd(dir, pkg),
};

/** Re-emit each of the three files from the vertical's source at `dirArg`. Throws `CannotRun`. */
export async function reEmitSurface(dirArg: string): Promise<{ pkg: Pkg; emitted: Emitted[] }> {
  const dir = resolve(dirArg);
  const pkg = readPkg(dir);
  const emitted: Emitted[] = [];
  for (const file of SURFACE_FILES) emitted.push(await EMITTERS[file](dir, pkg));
  return { pkg, emitted };
}

/** Where the source would declare what `file` describes, when it does; nothing is imported. */
function declaredSource(dir: string, pkg: Pkg, file: SurfaceFile): string | undefined {
  if (file === 'model.json') return MODEL_SOURCES.find((s) => existsSync(join(dir, s)));
  if (file === 'openapi.json') return existsSync(join(dir, API_SOURCE)) ? API_SOURCE : undefined;
  const entry = pkg.substrat?.permissions;
  return entry === undefined || entry === null ? undefined : `package.json substrat.permissions (${String(entry)})`;
}

/** Lines longer than this are cut in a report: the line number says where, the start says what. */
const LINE_SHOWN = 160;
const shown = (line: string | undefined): string | null =>
  line === undefined ? null : line.length > LINE_SHOWN ? `${line.slice(0, LINE_SHOWN)}…` : line;

/** The first line at which two files part, 1-based, or null when they are the same. A side that has ended is null. */
export function firstDifference(committed: string, emitted: string): { line: number; committed: string | null; emitted: string | null } | null {
  if (committed === emitted) return null;
  const a = committed.split('\n');
  const b = emitted.split('\n');
  // The empty string after a final newline is the end of the file, not a line of it.
  const at = (lines: string[], i: number) => (i === lines.length - 1 && lines[i] === '' ? undefined : lines[i]);
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return { line: i + 1, committed: shown(at(a, i)), emitted: shown(at(b, i)) };
  }
  // Unreachable: two different strings split on one separator differ somewhere.
  return { line: n, committed: null, emitted: null };
}

/**
 * `firstDifference` for a JSON file, or null when the two differ in nothing but how they spell a
 * union of plain types (`oneSchemaShape`). A line is reported against whichever spelling of the
 * emitted file follows the committed one furthest, so a refusal names the change and not a spelling
 * above it that was never the reason.
 */
function firstJsonDifference(committed: string, emitted: string): ReturnType<typeof firstDifference> {
  const raw = firstDifference(committed, emitted);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(committed);
  } catch {
    return raw;
  }
  // Only a file the emitter wrote is read past its spelling: not one edited out of its layout, where
  // a key written twice would parse to something other than what a reviewer reads.
  if (json(parsed) !== committed) return raw;
  const one = json(oneSchemaShape(JSON.parse(emitted)));
  if (json(oneSchemaShape(parsed)) === one) return null;
  const respelled = firstDifference(committed, one);
  return respelled && respelled.line > raw.line ? respelled : raw;
}

/**
 * Reads a file of the revision, relative to the vertical; undefined when the revision has none.
 * The surface files are read through it, and so is a declared generated entry (`entryVerdict`).
 */
export type RevisionReader = (file: string) => string | undefined;

/** The working tree, which is what a push submits. */
export const workingTree =
  (dir: string): RevisionReader =>
  (file) => {
    const path = join(resolve(dir), file);
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  };

/**
 * The committed copy at HEAD of the repository holding `dir`: what the platform build judges, so
 * nothing a build step writes beside the source can stand in for the file the revision carries.
 * The working tree where `dir` is in no repository.
 */
export function committedRevision(dir: string): RevisionReader {
  const cwd = resolve(dir);
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd, stdio: 'ignore' });
  } catch {
    return workingTree(cwd);
  }
  return (file) => {
    try {
      return execFileSync('git', ['show', `HEAD:./${file}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return undefined;
    }
  };
}

/** Judge one re-emitted file against the revision's copy of it. */
export function judge(e: Emitted, raw: string): SurfaceVerdict {
  // A CRLF checkout is git's line-ending conversion of the same file, as `substrat entry` reads it.
  const committed = raw.replace(/\r\n/g, '\n');
  if ('unjudged' in e) return { file: e.file, status: 'unjudged', note: e.unjudged };
  if ('none' in e) {
    return { file: e.file, status: 'stray', note: `${e.file} is in the revision, but nothing emits it: there is no ${e.source}. Delete ${e.file}, or restore what it was emitted from.` };
  }
  const diff = e.file === 'PERMISSIONS.md' ? firstDifference(committed, e.content) : firstJsonDifference(committed, e.content);
  return diff ? { file: e.file, status: 'differs', ...diff } : { file: e.file, status: 'clean' };
}

/**
 * Re-emit and judge each file the revision carries, read through `read` (the working tree by
 * default). A file the revision does not carry is not re-emitted: when the source declares it, it is
 * refused as missing, by name; when it does not, there is nothing to judge. Throws `CannotRun` when
 * a carried file's source cannot be re-emitted.
 */
export async function checkSurface(dirArg: string, read: RevisionReader = workingTree(dirArg)): Promise<SurfaceReport> {
  const dir = resolve(dirArg);
  const pkg = readPkg(dir);
  const verdicts: SurfaceVerdict[] = [];
  for (const file of SURFACE_FILES) {
    const raw = read(file);
    if (raw === undefined) {
      const source = declaredSource(dir, pkg, file);
      verdicts.push(
        source
          ? { file, status: 'absent', note: `${file} is not in the revision, and ${source} declares what it would describe: a missing file is a difference (D-76).` }
          : { file, status: 'none' },
      );
      continue;
    }
    verdicts.push(judge(await EMITTERS[file](dir, pkg), raw));
  }
  return { verdicts, refused: verdicts.some((v) => REFUSING.has(v.status)), pkg: pkg.name };
}

/** What makes an unjudged PERMISSIONS.md judgeable: a renderer the vertical pins. */
const PIN = `pin ${MODEL_EMIT} ^${RENDERER_SINCE} or later as a devDependency and install`;

/** The verdicts that refuse a release: every one but `clean` and `none` (D-76). */
export const REFUSING: ReadonlySet<SurfaceStatus> = new Set(['differs', 'stray', 'absent', 'unjudged']);

/** The fix for a refused report, in the words a refusal and `--check` both print. */
export function surfaceFix(report: SurfaceReport): string {
  const refused = report.verdicts.filter((v) => REFUSING.has(v.status)).map((v) => v.file);
  const repo = report.pkg?.startsWith('@substrat-run/')
    ? ` (in the Substrat repository: \`${[...new Set(refused.map((f) => REPO_COMMAND[f]))].join(' && ')}\`)`
    : '';
  // Re-emitting cannot write PERMISSIONS.md without a renderer the vertical pins, so that comes first.
  const pin = report.verdicts.some((v) => v.status === 'unjudged')
    ? `first ${PIN}; then `
    : '';
  const checkpoint = refused.includes('PERMISSIONS.md') ? ' PERMISSIONS.md is a human checkpoint: read its diff before committing it.' : '';
  return (
    `Fix: in the app's directory ${pin}run \`substrat surface\`${repo}, which re-emits model.json, openapi.json and ` +
    `PERMISSIONS.md from the source with the ${MODEL_EMIT} the app pins. Commit the result and push again.${checkpoint}`
  );
}

/** One verdict as the lines a person reads. */
function verdictLines(v: SurfaceVerdict): string[] {
  switch (v.status) {
    case 'clean':
      return [`  ✓ ${v.file} is what the source emits`];
    case 'differs':
      return [
        `  ✗ ${v.file} differs from what the source emits, first at line ${v.line}:`,
        `      in the revision: ${v.committed ?? '(the file ends before this line)'}`,
        `      re-emitted:      ${v.emitted ?? '(the re-emitted file ends before this line)'}`,
      ];
    case 'stray':
    case 'absent':
      return [`  ✗ ${v.note}`];
    case 'unjudged':
      return [`  ✗ ${v.file} cannot be judged: ${v.note}.`];
    case 'none':
      return [];
  }
}

/** The report as the build log and `--check` print it. */
export function formatSurfaceReport(report: SurfaceReport): string {
  const lines = report.verdicts.flatMap(verdictLines);
  if (report.verdicts.every((v) => v.status === 'none')) lines.push('  – no model.json, openapi.json or PERMISSIONS.md: this app declares none of what they describe');
  return [`surface (D-76): ${report.refused ? 'refused' : 'held'}`, ...lines, ...(report.refused ? [`  ${surfaceFix(report)}`] : [])].join('\n');
}

/**
 * The refusal sentence the platform build answers with: every refused file by name, with its
 * first differing line, and the fix. Null when the report is not a refusal.
 */
export function surfaceRefusal(report: SurfaceReport): string | null {
  if (!report.refused) return null;
  const parts = report.verdicts.flatMap((v) => {
    if (v.status === 'stray' || v.status === 'absent') return [v.note!];
    if (v.status === 'unjudged') return [`${v.file} cannot be judged: ${v.note}.`];
    if (v.status !== 'differs') return [];
    return [
      `${v.file} is not what the source emits, first at line ${v.line}: the revision has ` +
        `${v.committed === null ? 'nothing there' : q(v.committed!)} where re-emitting gives ${v.emitted === null ? 'nothing' : q(v.emitted!)}.`,
    ];
  });
  return `the release's reviewed surface is not what its source emits (D-76). ${parts.join(' ')} ${surfaceFix(report)}`;
}

export interface SurfaceWriteResult {
  readonly written: SurfaceFile[];
  readonly unchanged: SurfaceFile[];
  readonly skipped: { file: SurfaceFile; note: string }[];
}

/** `substrat surface` without `--check`: write each file the source emits. */
export async function writeSurface(dirArg: string): Promise<SurfaceWriteResult> {
  const dir = resolve(dirArg);
  const { emitted } = await reEmitSurface(dir);
  const result: SurfaceWriteResult = { written: [], unchanged: [], skipped: [] };
  for (const e of emitted) {
    if ('none' in e) continue;
    if ('unjudged' in e) {
      result.skipped.push({ file: e.file, note: e.unjudged });
      continue;
    }
    const path = join(dir, e.file);
    if (existsSync(path) && readFileSync(path, 'utf8') === e.content) {
      result.unchanged.push(e.file);
      continue;
    }
    writeFileSync(path, e.content);
    result.written.push(e.file);
  }
  return result;
}

export function formatSurfaceWrite(r: SurfaceWriteResult): string {
  return [
    ...r.written.map((f) => `✓ wrote ${f}`),
    ...r.unchanged.map((f) => `✓ ${f} is up to date`),
    ...r.skipped.map((s) => `✗ ${s.file} not written: ${s.note}. To write it, ${PIN}, then run \`substrat surface\` again.`),
    ...(r.written.length + r.unchanged.length + r.skipped.length === 0
      ? ['– nothing to emit: no model, API document or permission surface is declared']
      : []),
    ...(r.written.includes('PERMISSIONS.md') ? ['PERMISSIONS.md is a human checkpoint: read its diff before committing it.'] : []),
  ].join('\n');
}
