import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** Parse a leading `major.minor.patch`. */
function parse(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function olderThan(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  return false;
}

/** The version of the `@substrat-run/boundary-lint` this CLI judges a push with. */
export function bundledBoundaryLintVersion(): string | null {
  try {
    const entry = new URL(import.meta.resolve('@substrat-run/boundary-lint'));
    const pkg = JSON.parse(readFileSync(new URL('../package.json', entry), 'utf8')) as { version?: string };
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

/** The version the project itself has installed, looking up through its parents like node does. */
export function installedBoundaryLintVersion(root: string): string | null {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', '@substrat-run', 'boundary-lint', 'package.json');
    if (existsSync(file)) {
      try {
        return (JSON.parse(readFileSync(file, 'utf8')) as { version?: string }).version ?? null;
      } catch {
        return null;
      }
    }
    if (dirname(dir) === dir) return null;
  }
}

/**
 * A line to print when the project's own boundary-lint is older than the one `push` judges with
 * (#4590): the local `npx substrat-boundary-lint` passes, and the push then refuses a rule it did
 * not know. Null when the project has none installed, when either version is unreadable, or when
 * the local one is as new.
 */
export function boundaryLintOlderNote(local: string | null, bundled: string | null): string | null {
  const a = local && parse(local);
  const b = bundled && parse(bundled);
  if (!a || !b || !olderThan(a, b)) return null;
  return (
    `warning: this project's @substrat-run/boundary-lint is ${local}, older than the ${bundled} this push ` +
    'judges with — a rule added since may refuse code the local `substrat-boundary-lint` passes. ' +
    'Update it (`npm install -D @substrat-run/boundary-lint@latest`).'
  );
}
