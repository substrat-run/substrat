// Marks the build's top-level initializers as removable, so a bundler can drop the ones nothing uses.
//
// A schema is an expression, `export const Deploy = z.object({ … }).strict()`, and to a bundler an
// expression that CALLS something may have effects, so it stays in the bundle and runs when the
// module loads, whether or not anything imports `Deploy`. This package holds thousands of them, and
// a vertical's worker built about 14 MB of schemas at startup (Cloudflare refuses a Worker whose
// startup costs too much CPU, validation 10021) most of which it never reads.
//
// The remedy is the annotation bundlers read: `/* @__PURE__ */ (() => <initializer>)()` says the
// call has no effect and its result may go unused, so the statement is removed when nothing refers
// to the name. The initializer goes in an arrow because the annotation covers one call, never a
// chain: `/* @__PURE__ */ z.object(…).strict()` marks `z.object(…)` and leaves `.strict()`.
//
// It is true of this package and has to stay true: a top-level initializer builds a value and does
// nothing else (no registry, no global, no I/O; `lint:deps` and review hold it). A top-level
// STATEMENT that does something is untouched and keeps whatever it names. Only `const`
// declarations of one plain name are wrapped, and one whose initializer awaits is left as it is.
//
// The expressions the build repeats are first made one instance each (`share-schemas.mjs`).
//
// Run after `tsc`, over `dist/*.js`, and safe to run twice.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import { shareSchemas } from './share-schemas.mjs';

const MARK = '/* @__PURE__ */';
const dist = new URL('../dist/', import.meta.url);

/** True for a call, a `new`, a tagged template, or a member chain over one: what a bundler must assume has effects. */
function mayHaveEffects(node) {
  switch (node.type) {
    case 'CallExpression':
    case 'OptionalCallExpression':
    case 'NewExpression':
    case 'TaggedTemplateExpression':
      return true;
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return mayHaveEffects(node.object);
    case 'ParenthesizedExpression':
    case 'TSNonNullExpression':
      return mayHaveEffects(node.expression);
    default:
      return false;
  }
}

/** Whether `node` awaits outside any function of its own (a top-level await cannot move into an arrow). */
function awaits(node) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'AwaitExpression') return true;
  if (/Function|Method|Class/.test(node.type)) return false;
  return Object.entries(node).some(([key, value]) => {
    if (key === 'loc' || key === 'start' || key === 'end') return false;
    return Array.isArray(value) ? value.some(awaits) : value && typeof value === 'object' && awaits(value);
  });
}

/** The [start, end] ranges of the initializers to wrap in `source`. */
function initializersToWrap(source) {
  const ranges = [];
  const { program } = parse(source, { sourceType: 'module', ranges: true });
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
    for (const { id, init } of declaration.declarations) {
      if (id.type !== 'Identifier' || !init || !mayHaveEffects(init) || awaits(init)) continue;
      // Already marked: a second run, or a call someone annotated by hand.
      if (source.slice(Math.max(0, init.start - 40), init.start).includes('@__PURE__')) continue;
      ranges.push([init.start, init.end]);
    }
  }
  return ranges;
}

const before = new Map(
  readdirSync(dist)
    .filter((entry) => entry.endsWith('.js'))
    .map((entry) => [entry, readFileSync(new URL(entry, dist), 'utf8')]),
);
const { files, replaced, shared } = shareSchemas(before);

let wrapped = 0;
for (const [entry, source] of files) {
  const ranges = initializersToWrap(source);
  let out = source;
  // From the end, so an edit does not move the ones before it.
  for (const [start, end] of ranges.sort((a, b) => b[0] - a[0])) {
    out = `${out.slice(0, start)}${MARK} (() => ${out.slice(start, end)})()${out.slice(end)}`;
  }
  if (out !== before.get(entry)) writeFileSync(new URL(entry, dist), out);
  wrapped += ranges.length;
}
console.log(`annotate-pure: marked ${wrapped} top-level initializers in dist, and ${replaced} repeated schemas share ${shared} instances`);
