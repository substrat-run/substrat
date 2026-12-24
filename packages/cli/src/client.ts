/**
 * `substrat client [dir] [--check]` — an app's typed browser client, emitted where the app is (#4361).
 *
 * In this repository `tools/client-emit.mts` emits each opted-in app's client and
 * `lint:client --check` gates it. An app built anywhere else had no way to run the emitter, so its
 * pages called the API by hand. This command is that tool's job for one app, from the app's own
 * directory: read `substrat.client`, render, then write the file or, with `--check`, diff it.
 *
 * The rendering is `renderClientFrom` from the APP's own `@substrat-run/model-emit`, as
 * `substrat entry` does it and for the same reason: the file is part of the app's source, so the
 * version that decides it is the one in the app's lockfile.
 *
 * Every module `substrat.client.model` names is imported in ONE bundle. The emitter knows an entity
 * by the identity of its schema object, and a module bundled twice has two of each: the client would
 * then spell an entity out wherever an operation answers it, instead of naming it.
 *
 * Exit codes follow the repo tool's: 0 = written or clean, 1 = drift (`--check`), 2 = cannot run.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CannotRun } from './changeset.js';
import { pinnedModelEmit } from './entry.js';
import { importBundledAsData } from './push.js';
import { firstDifference, workingTree, type RevisionReader } from './surface.js';

const MODEL_EMIT = '@substrat-run/model-emit';
/** The first `@substrat-run/model-emit` that exports `renderClientFrom`; the release carrying #4361 publishes it. */
export const CLIENT_RENDERER_SINCE = '0.25.0';

/** The part of a declaration this reads itself; the emitter validates the whole of it. */
interface ClientConfig {
  readonly out: string;
}

/** The part of the app's model-emit this calls. Typed here, never imported. */
interface ClientEmitter {
  clientConfigs?: (app: string, declared: unknown) => ClientConfig[];
  clientModels?: (config: ClientConfig) => readonly string[];
  isModelFile?: (entry: string) => boolean;
  renderClientFrom?: (
    app: string,
    config: ClientConfig,
    modules: readonly { label: string; exports: Record<string, unknown> }[],
  ) => { content: string; operations: number };
}

export interface ClientFileResult {
  /** The emitted file, relative to the app. */
  readonly out: string;
  /** How many operations the client has a method for. */
  readonly operations: number;
  readonly status: 'written' | 'unchanged' | 'clean' | 'drifted' | 'missing';
  /** `drifted`: the first line that is not the same, 1-based, and both sides of it. */
  readonly diff?: { readonly line: number; readonly committed: string | null; readonly emitted: string | null };
}

export interface ClientResult {
  /** 0 written or clean, 1 a file drifted or is missing under `--check`. Cannot-run is a thrown `CannotRun`. */
  readonly code: 0 | 1;
  /** The model-emit version that rendered them, when its package.json could be read. */
  readonly version: string | undefined;
  readonly files: readonly ClientFileResult[];
}

/** `substrat.client` as package.json has it, undefined when it declares none. */
function declaredClient(dir: string): { app: string; declared: unknown } {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new CannotRun(`no package.json under ${dir} — run this from the app's directory, or name it (\`substrat client <dir>\`).`);
  }
  let pkg: { name?: string; substrat?: { client?: unknown } };
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as typeof pkg;
  } catch (e) {
    throw new CannotRun(`${pkgPath} is not valid JSON: ${(e as Error).message}`);
  }
  return { app: pkg.name ?? '.', declared: pkg.substrat?.client };
}

/**
 * The client the app's release holds, for the entry to serve at `/api/client.ts` (#4395): the file
 * `substrat.client.out` names, as committed. Not rendered here: D-95 holds that file equal to the
 * render, and the entry carries the very bytes the release is judged on. Undefined when the app
 * declares no client, declares several (each belongs to a base URL of its own, and one mount serves
 * one), or the file is not there yet.
 */
export function committedClientSource(dir: string, declared: unknown, read: RevisionReader = workingTree(dir)): string | undefined {
  const configs = Array.isArray(declared) ? declared : declared ? [declared] : [];
  const out = configs.length === 1 ? (configs[0] as { out?: unknown }).out : undefined;
  return typeof out === 'string' ? read(out)?.replace(/\r\n/g, '\n') : undefined;
}

/** Whether the app at `dirArg` declares a generated client. */
export const declaresClient = (dirArg: string): boolean => Boolean(declaredClient(resolve(dirArg)).declared);

/**
 * The app's model-emit when it can render a client, else why not. A caller for whom the client is
 * the job refuses with it; one that only looks at it on the way past prints it.
 */
async function emitterOf(dir: string): Promise<{ emit: Required<ClientEmitter>; version: string | undefined }> {
  const { emit, version } = await pinnedModelEmit<ClientEmitter>(dir, 'client');
  const { clientConfigs, clientModels, isModelFile, renderClientFrom } = emit;
  if (!clientConfigs || !clientModels || !isModelFile || !renderClientFrom) {
    throw new ClientRendererMissing(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} cannot render a client here (renderClientFrom, since ${CLIENT_RENDERER_SINCE}).\n` +
        `  Remedy: upgrade it (npm i -D ${MODEL_EMIT}@^${CLIENT_RENDERER_SINCE}).`,
    );
  }
  return { emit: { clientConfigs, clientModels, isModelFile, renderClientFrom }, version };
}

/** The app pins a model-emit from before `renderClientFrom`. */
export class ClientRendererMissing extends CannotRun {}

/**
 * Emit (or with `check`, diff) every client the app at `dirArg` declares. Throws `CannotRun`.
 * `read` is the copy `check` holds the files to: the working tree, or the committed revision the
 * platform build judges (`clientVerdict`).
 */
export async function emitClients(
  dirArg: string,
  opts: { readonly check?: boolean; readonly read?: RevisionReader } = {},
): Promise<ClientResult> {
  const dir = resolve(dirArg);
  const read = opts.read ?? workingTree(dir);
  const { app, declared } = declaredClient(dir);
  if (!declared) {
    throw new CannotRun(
      'package.json declares no `substrat.client`, so there is no client to emit.\n' +
        '  Declare one (model, entities, operations, out, name): see https://substrat.net/reference/cli#client',
    );
  }
  const { emit, version } = await emitterOf(dir);
  /** The emitter refuses what the author must fix, by name: it is another copy of the class. */
  const orCannot = <T>(run: () => T): T => {
    try {
      return run();
    } catch (e) {
      if (e instanceof Error && e.name === 'ClientEmitError') throw new CannotRun(e.message);
      throw e;
    }
  };

  // Every client is rendered before any file is written, so a refusal leaves none of them half done.
  const rendered: { out: string; content: string; operations: number }[] = [];
  for (const [i, config] of orCannot(() => emit.clientConfigs(app, declared)).entries()) {
    const labels = emit.clientModels(config);
    const specifiers = labels.map((label) => {
      if (!emit.isModelFile(label)) return label;
      const path = resolve(dir, label);
      if (!existsSync(path)) throw new CannotRun(`substrat.client.model names ${label}, which does not exist`);
      return path;
    });
    let exports: Record<string, Record<string, unknown>>;
    try {
      exports = await importBundledAsData(
        dir,
        `client-input-${i}`,
        specifiers.map((s, n) => `export * as m${n} from ${JSON.stringify(s)};\n`).join(''),
      );
    } catch (e) {
      throw new CannotRun(
        `${labels.join(' + ')} could not be bundled and imported as data.\n  ${e instanceof Error ? e.message : String(e)}\n` +
          '  Remedy: fix the module so it loads, and declare as a dependency any package it or substrat.client.model names.',
      );
    }
    const modules = labels.map((label, n) => ({ label, exports: exports[`m${n}`]! }));
    rendered.push({ out: config.out, ...orCannot(() => emit.renderClientFrom(app, config, modules)) });
  }

  const files = rendered.map(({ out, content, operations }): ClientFileResult => {
    const path = join(dir, out);
    // A CRLF checkout is git's line-ending conversion of the same file, as `substrat entry` reads it.
    const current = read(out)?.replace(/\r\n/g, '\n');
    if (opts.check) {
      if (current === undefined) return { out, operations, status: 'missing' };
      const diff = firstDifference(current, content);
      return diff ? { out, operations, status: 'drifted', diff } : { out, operations, status: 'clean' };
    }
    if (current === content) return { out, operations, status: 'unchanged' };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return { out, operations, status: 'written' };
  });
  return { code: files.some((f) => f.status === 'drifted' || f.status === 'missing') ? 1 : 0, version, files };
}

export interface ClientVerdict {
  readonly line: string;
  /** The sentence the release is refused with (D-95), or null when the client is current or not judged. */
  readonly refusal: string | null;
}

/**
 * The platform build's half of the check (D-95): the re-emit `substrat client --check` makes, by
 * the model-emit the app pins, held to the files the revision carries (`read`, the committed
 * copy), so a release `substrat push` uploads and one the studio builds are held alike. An app
 * declaring no client is not judged (undefined). One whose model-emit predates the renderer cannot
 * be compared, and is said so rather than refused, as `substrat surface` says it.
 */
export async function clientVerdict(dirArg: string, read: RevisionReader): Promise<ClientVerdict | undefined> {
  const dir = resolve(dirArg);
  if (!declaresClient(dir)) return undefined;
  const fix =
    "Fix: in the app's directory run `substrat client`, which re-emits it from substrat.client with the " +
    `${MODEL_EMIT} the app pins. Commit the result and push again.`;
  let result: ClientResult;
  try {
    result = await emitClients(dir, { check: true, read });
  } catch (err) {
    if (!(err instanceof CannotRun)) throw err;
    const why = err.message.replace(/\n\s*/g, ' ');
    if (err instanceof ClientRendererMissing) return { line: `client (D-95): not judged\n  – ${why}`, refusal: null };
    return {
      line: `client (D-95): refused\n  ✗ ${why}`,
      refusal:
        `the release's browser client cannot be re-emitted from its declarations (D-95): ${why} ` +
        "Run `substrat client --check` in the app's directory to see the same.",
    };
  }
  const by = `${MODEL_EMIT}${result.version ? ` ${result.version}` : ''}`;
  const lines = result.files.map((f) =>
    f.status === 'clean'
      ? `  ✓ ${f.out} matches its declarations (rendered by ${by})`
      : f.status === 'missing'
        ? `  ✗ ${f.out} is not in the revision`
        : `  ✗ ${f.out} differs from what ${by} renders, first at line ${f.diff!.line}`,
  );
  const wrong = result.files.filter((f) => f.status !== 'clean');
  if (wrong.length === 0) return { line: `client (D-95): held\n${lines.join('\n')}`, refusal: null };
  const why = wrong.map((f) =>
    f.status === 'missing'
      ? `${f.out} is not in the revision, and package.json substrat.client declares it: a missing file is a difference.`
      : `${f.out} is not what ${by} renders from substrat.client, first at line ${f.diff!.line}: the revision has ` +
        `${f.diff!.committed === null ? 'nothing there' : JSON.stringify(f.diff!.committed)} where re-emitting gives ` +
        `${f.diff!.emitted === null ? 'nothing' : JSON.stringify(f.diff!.emitted)}.`,
  );
  return {
    line: `client (D-95): refused\n${lines.join('\n')}`,
    refusal: `the release's browser client is not what its declarations render (D-95). ${why.join(' ')} ${fix}`,
  };
}

/** The result as the command prints it. */
export function formatClientResult(r: ClientResult): string {
  const by = `${MODEL_EMIT}${r.version ? ` ${r.version}` : ''}`;
  const lines = r.files.flatMap((f): string[] => {
    const size = `${f.operations} operation${f.operations === 1 ? '' : 's'}`;
    switch (f.status) {
      case 'written':
        return [`✓ wrote ${f.out} (${size}, ${by})`];
      case 'unchanged':
        return [`✓ ${f.out} is up to date (${size}, ${by})`];
      case 'clean':
        return [`✓ ${f.out} matches its declarations (${size}, ${by})`];
      case 'missing':
        return [`✗ ${f.out} does not exist`];
      case 'drifted':
        return [
          `✗ ${f.out} is not what its declarations render with ${by}, first at line ${f.diff!.line}:`,
          `    in the file: ${f.diff!.committed ?? '(the file ends before this line)'}`,
          `    re-emitted:  ${f.diff!.emitted ?? '(the re-emitted file ends before this line)'}`,
        ];
    }
  });
  if (r.code !== 0) lines.push('  Run `substrat client` and commit the diff.');
  return lines.join('\n');
}
