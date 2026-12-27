// The builder image's pull request job (ci.yml, builder-image) runs when a file it depends on changes.
// The image installs only some workspace members (builder.Dockerfile), and check 5 of
// tools/builder-image-check.sh bundles the entry points a session runs from the toolchain, so an
// entry that starts importing a member the image leaves out fails that check. This test holds the
// job's trigger to check 5's entries: each entry, and every file it reaches by a relative import,
// must make the job run. Files under packages/, engines/ and connectors/ are left out of that
// rule, because the image selects those directories whole. Build output (dist/) and the
// materialized template are judged by their sources elsewhere.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

/** The builder_image corner's pattern in ci.yml. */
function cornerPattern() {
  const line = read('.github/workflows/ci.yml').split('\n').find((l) => /^\s*corner builder_image '/.test(l));
  assert.ok(line, 'ci.yml has no `corner builder_image` line');
  return new RegExp(/'([^']+)'/.exec(line)[1]);
}

/** Check 5's entries: the paths the `for entry in … ; do` loop of builder-image-check.sh bundles. */
function checkEntries() {
  const loop = /for entry in ([\s\S]*?); do/.exec(read('tools/builder-image-check.sh'));
  assert.ok(loop, 'builder-image-check.sh has no `for entry in … ; do` loop');
  return loop[1].split(/[\s\\]+/).filter(Boolean);
}

/** A relative import's file: as written, or the TypeScript source a `.js`/`.mjs` import names. */
function resolveImport(from, specifier) {
  const path = normalize(join(dirname(from), specifier)).split('\\').join('/');
  for (const candidate of [path, path.replace(/\.js$/, '.ts'), path.replace(/\.mjs$/, '.mts')]) {
    if (existsSync(join(root, candidate))) return candidate;
  }
  return null;
}

/** Every file reached from `entries` by relative imports, the entries included. */
function reached(entries) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, specifier] of read(file).matchAll(/(?:\bfrom|\bimport\s*\(?)\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const target = resolveImport(file, specifier);
      if (target) stack.push(target);
    }
  }
  return [...seen];
}

const WHOLE = /^(packages|engines|connectors)\//;

test("the builder image job runs on a change to any file check 5's entries reach outside the wholly selected directories", () => {
  const pattern = cornerPattern();
  const entries = checkEntries();
  assert.ok(entries.length > 0, 'check 5 lists no entries');
  const judged = reached(entries.filter((e) => !WHOLE.test(e)));
  assert.ok(judged.some((f) => f.startsWith('tools/')) && judged.some((f) => f.startsWith('apps/builder/src/')));
  const missed = judged.filter((f) => !WHOLE.test(f) && !pattern.test(f));
  assert.deepEqual(missed, [], `ci.yml's builder_image corner does not run on: ${missed.join(', ')}`);
});
