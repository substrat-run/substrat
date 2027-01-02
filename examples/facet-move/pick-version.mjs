#!/usr/bin/env node
/**
 * Make this tree one of the fixture's versions: `pnpm pick <a|b|b2|c>`.
 *
 * Writes `substrat.entry.scopes` in package.json and `RELEASE` in src/release.ts, then renders the entry from
 * them with the CLI this tree pins. The committed tree is `a`, and `pnpm pick a` puts it back.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

/** Whether each version declares both object forms. */
const BOTH_FORMS = { a: false, b: true, b2: true, c: false };

/** package.json's text and src/release.ts's as `version` has them. */
export function pick(version, packageJson, release) {
  if (!Object.hasOwn(BOTH_FORMS, version)) throw new Error(`no version '${version}': name one of ${Object.keys(BOTH_FORMS).join(', ')}`);
  const pkg = JSON.parse(packageJson);
  delete pkg.substrat.entry.scopes;
  if (BOTH_FORMS[version]) pkg.substrat.entry.scopes = 'new-supervised';
  const line = /^export const RELEASE: Release = '[^']*';$/m;
  if (!line.test(release)) throw new Error('src/release.ts holds no RELEASE line to write');
  return {
    packageJson: `${JSON.stringify(pkg, null, 2)}\n`,
    release: release.replace(line, `export const RELEASE: Release = '${version}';`),
  };
}

if (import.meta.main) {
  const [pkgFile, releaseFile] = ['package.json', 'src/release.ts'].map((f) => new URL(f, import.meta.url));
  try {
    const out = pick(process.argv[2], readFileSync(pkgFile, 'utf8'), readFileSync(releaseFile, 'utf8'));
    writeFileSync(pkgFile, out.packageJson);
    writeFileSync(releaseFile, out.release);
    // `substrat` is on the PATH of a package script, which is how this runs (`pnpm pick`).
    execFileSync('substrat', ['entry'], { stdio: 'inherit' });
    console.log(`this tree is version ${process.argv[2]} now`);
  } catch (e) {
    console.error(`pick: ${e.message}`);
    process.exit(1);
  }
}
