// One instance for each schema expression the build repeats.
//
// A schema is never free: `z.string().min(1)` leaves about 1.8 kB on the heap, and this package
// wrote it out some five hundred times. Every worker that loads the package builds each copy while
// its module scope runs and keeps it for the isolate's life (#4442). This moves each expression the
// build repeats into `dist/shared-schemas.js` and has every place that wrote it read the one instance.
//
// That is right only while no call changes a schema or answers anything but one, and zod has calls
// that do: `.register()` records the instance it is called on, `.parse()` answers a value, and
// `z.registry()` something meant to be its own. So the calls are a list (`SHAREABLE`), and a
// repeatable expression with any other stops the build and names it.
//
// An expression is shared when it says everything about itself: a chain of calls on zod's `z` whose
// arguments are literals, or more such chains. One that names anything else or holds a function
// stays where it is, and so does one that is a whole declaration: two exported schemas stay two
// values, whatever they have in common. (`.brand()` and `.register()` answer the very schema they are
// called on, so what comes before them in a declaration is not shared either.)
//
// Nothing is deferred. Fields behind a `shape` accessor would free more, but zod reads such an
// object as one that may contain itself and keeps the slower, cycle-tracking parse for it.
import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';

export const SHARED_MODULE = 'shared-schemas.js';
const PREFIX = '__shared_';
const ENTRY = new RegExp(`^export const (${PREFIX}[0-9a-f]+) = /\\* @__PURE__ \\*/ \\(\\(\\) => (.*)\\)\\(\\);$`, 'gm');

/** The calls that answer a schema and change nothing: a new one, or for `.finite()` the one it is called on. */
const SHAREABLE = new Set([
  'array', 'boolean', 'catch', 'datetime', 'default', 'discriminatedUnion', 'email', 'enum', 'finite',
  'int', 'literal', 'looseObject', 'max', 'min', 'never', 'nonnegative', 'null', 'nullable',
  'nullish', 'number', 'object', 'optional', 'passthrough', 'positive', 'record', 'regex', 'strict',
  'string', 'trim', 'tuple', 'union', 'unknown', 'url', 'uuid',
]);

const isLiteral = (node) => {
  switch (node?.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
    case 'NullLiteral':
    case 'RegExpLiteral':
      return true;
    case 'UnaryExpression':
      return isLiteral(node.argument);
    case 'ArrayExpression':
      return node.elements.every(isSelfContained);
    case 'ObjectExpression':
      return node.properties.every((p) => p.type === 'ObjectProperty' && !p.computed && isSelfContained(p.value));
    default:
      return false;
  }
};
/** A chain of calls on `z`, every argument of which is a literal or another such chain. */
const isSchemaChain = (node) => {
  if (node?.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || node.callee.computed) return false;
  const on = node.callee.object;
  if (!((on.type === 'Identifier' && on.name === 'z') || isSchemaChain(on)) || !node.arguments.every(isSelfContained)) return false;
  const method = node.callee.property.name;
  if (!SHAREABLE.has(method)) {
    throw new Error(`share-schemas: \`.${method}()\` is not among the calls known to be safe to share. Add it to SHAREABLE if it answers a schema and changes nothing; otherwise keep it out of a self-contained expression.`);
  }
  // A parse hands these values out: a default copied one level deep, a `.catch()` as it is. One with
  // anything in it to change would be one value for the readers of every place that wrote it.
  const within = (arg) => arg.elements ?? arg.properties;
  if (method === 'catch') return !node.arguments.some(within);
  return method !== 'default' || !node.arguments.some((arg) => within(arg)?.length);
};
const isSelfContained = (node) => isLiteral(node) || isSchemaChain(node);

/** The outermost schema chains below `node`, outside any function (which builds when it runs, not when the module loads). */
function chainsIn(node) {
  return Object.entries(node).flatMap(([key, value]) => (key === 'loc' ? [] : [value].flat().flatMap(chainsAt)));
}
const chainsAt = (node) => {
  if (typeof node?.type !== 'string' || /Function|Method|Class/.test(node.type)) return [];
  // Whatever it is handed: it records the instance it is called on, which may be one other places read.
  if (node.type === 'CallExpression' && node.callee.property?.name === 'register') {
    throw new Error('share-schemas: `.register()` inside another expression would register a schema other places may share. Register it in a declaration of its own.');
  }
  return isSchemaChain(node) ? [node] : chainsIn(node);
};

/** The outermost schema chains inside `source`'s top-level initializers, and the text of a node on one line, without comments. */
function shareable(source) {
  const found = [];
  const { program, comments } = parse(source, { sourceType: 'module' });
  // Only zod's own `z`: another module's may be anything.
  const importsZ = (s) => s.type === 'ImportDeclaration' && s.source.value === 'zod' && s.specifiers.some((it) => it.local.name === 'z' && it.imported?.name === 'z');
  if (!program.body.some(importsZ)) return { found, textOf: () => '' };
  const textOf = ({ start, end }) => {
    let text = '';
    for (const comment of comments) {
      if (comment.start < start || comment.end > end) continue;
      text += source.slice(start, comment.start);
      start = comment.end;
    }
    return (text + source.slice(start, end)).replace(/\s*\n\s*/g, ' ');
  };
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
    for (const { init } of declaration.declarations) {
      // The declaration's own chain stays whole: `.brand()` answers the schema it was called on, so
      // sharing what comes before it would make two exported schemas one. Only its arguments are read.
      let own = init;
      while (own?.type === 'CallExpression' && own.callee.type === 'MemberExpression') {
        found.push(...own.arguments.flatMap(chainsAt));
        own = own.callee.object;
      }
      found.push(...chainsAt(own));
    }
  }
  return { found, textOf };
}

/**
 * `files` (name to source) with every repeated expression read from the shared module, which is
 * among the answer's files when anything is shared. Run again over its own answer it changes nothing.
 */
export function shareSchemas(files) {
  const out = new Map(files);
  out.delete(SHARED_MODULE);
  // What an earlier run shared, for the files that still read it. `tsc` rewrites every file but leaves
  // that module behind, and an entry nothing reads must not decide what this build shares.
  const inUse = new Set([...out.values()].flatMap((source) => source.match(new RegExp(`${PREFIX}[0-9a-f]+`, 'g')) ?? []));
  const known = new Map([...(files.get(SHARED_MODULE) ?? '').matchAll(ENTRY)].filter(([, name]) => inUse.has(name)).map(([, name, text]) => [text, name]));

  const read = [...out].map(([file, source]) => ({ file, ...shareable(source) }));
  // Every chain is counted, at every depth, before any is chosen.
  const times = new Map();
  for (const { found, textOf } of read) {
    const count = (node) => {
      times.set(textOf(node), (times.get(textOf(node)) ?? 0) + 1);
      chainsIn(node).forEach(count);
    };
    found.forEach(count);
  }
  // The outermost repeated one is shared; one written once is opened, for the repeated ones inside it.
  const places = read.flatMap(({ file, found, textOf }) => {
    const choose = (node) => {
      const text = textOf(node);
      return known.has(text) || times.get(text) > 1 ? [{ file, node, text }] : chainsIn(node).flatMap(choose);
    };
    return found.flatMap(choose);
  });
  const nameOf = (text) => known.get(text) ?? `${PREFIX}${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;

  const shared = new Map([...known].map(([text, name]) => [name, text]));
  const imports = new Map();
  let replaced = 0;
  // From the end of each file, so an edit does not move the ones before it.
  for (const { file, node: { start, end }, text } of places.sort((a, b) => b.node.start - a.node.start)) {
    const name = nameOf(text);
    shared.set(name, text);
    imports.set(file, (imports.get(file) ?? new Set()).add(name));
    const source = out.get(file);
    // The lines it spanned are kept, so the source maps still hold.
    out.set(file, source.slice(0, start) + name + '\n'.repeat(source.slice(start, end).split('\n').length - 1) + source.slice(end));
    replaced += 1;
  }
  for (const [file, names] of imports) {
    out.set(file, `import { ${[...names].sort().join(', ')} } from './${SHARED_MODULE}'; ${out.get(file)}`);
  }
  if (shared.size > 0) {
    const lines = [...shared].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, text]) => `export const ${name} = /* @__PURE__ */ (() => ${text})();`);
    out.set(SHARED_MODULE, `import { z } from 'zod';\n${lines.join('\n')}\n`);
  }
  return { files: out, replaced, shared: shared.size };
}
