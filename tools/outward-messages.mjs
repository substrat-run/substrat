#!/usr/bin/env node
/**
 * The outward-words checkpoint for what the platform's servers say (D-75).
 *
 * `tools/docs-outward-words.mjs` holds the manual to D-75's words. The servers say things
 * too, and a person reads those first: a problem document's `detail`, a refusal, a log line
 * in the tenant's logs, a page the router answers. The CLI, the dashboard and the console
 * show them as they arrive, so a server that says *vertical* puts the retired word on every
 * screen that renders its answer. This reads them.
 *
 * ## What it reads
 *
 * Every string and template literal holding a space, in the shipped source (not tests, not
 * fixtures, not generated files) of the packages listed in `ROOTS`: the control plane, the
 * router, the app host, the kernel with its adapters, the published modules, the connectors, and the build-time tools
 * whose words reach a builder (`model-emit`, `model-view`, `boundary-lint`, the studio's
 * workspace gates, and the studio's model prompt and tool descriptions in `builder-generator`,
 * which a model reads in the same words). A template literal is read whole,
 * with each `${…}` as a gap. It applies the manual's own rules (`KEEP`): a code span,
 * a URL, a quoted mention and the senses D-75 does not retire pass. On top of those, the
 * shapes only code has:
 *
 * - **SQL.** A literal holding a SQL clause with its structure (`SELECT`, `FROM scopes`,
 *   `x AS vertical`, `vertical TEXT`, `AND vertical = ?`), a placeholder where SQL puts one or
 *   nothing but a column list is a statement or a piece of one, and its `vertical` is a column
 *   (`SELECT vertical FROM scopes`). Column names keep the code's words, as the code does. A
 *   keyword alone is not SQL (`choose a vertical OR an engine`), and neither is a question mark
 *   (`which vertical?`).
 * - **A name, not a word.** `substrat.vertical`, `/verticals/:slug`, `--vertical`,
 *   `?vertical=`, `x-substrat-vertical`, `{ vertical, scope }`: a field, a path, a flag, a
 *   parameter, a header, a shape. A joiner counts only when a name follows it, so a sentence
 *   that ends on the word (`redeploy the vertical.`) is still read.
 * - **Not text at all.** An import source, an object key, a type, a tagged template, and a
 *   literal with no whitespace (an identifier, an event type, a slug).
 *
 * A literal that must keep the word says why, in a comment on its line or the line above:
 * `// outward-words-allow: <reason>`. The marker inside a literal's own text allows nothing.
 *
 * ## The ledger
 *
 * `PENDING` names every file still to convert and how many literals it holds, grouped by
 * area, so the PR that converts an area deletes its group. The count is exact both ways: a
 * file with more literals than its entry is red, so a pending file cannot grow a new one;
 * a file with fewer is red too, so the list only shrinks. A file not in the ledger is held
 * to none.
 *
 *   node tools/outward-messages.mjs            report, exit 0
 *   node tools/outward-messages.mjs --check    CI (inside lint:docs): exit 1 on an offence or a stale entry
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseTypeScript } from '@babel/parser';
import { KEEP, RETIRED, segments } from './docs-outward-words.mjs';
import { isMainModule, repoRoot } from './repo-path.mjs';

/** The packages whose words are read. */
export const ROOTS = [
  'apps/control-plane',
  'apps/router',
  'apps/vertical-egress',
  'connectors',
  'engines',
  'packages/adapter-cloudflare',
  'packages/adapter-sqlite',
  'packages/boundary-lint',
  'packages/builder-generator',
  'packages/builder-workspace',
  'packages/console-data',
  'packages/contracts',
  'packages/control-plane-api',
  'packages/control-plane-client',
  'packages/kernel',
  'packages/model-emit',
  'packages/model-view',
  'packages/vertical-auth',
  'packages/vertical-host',
];

/** Is `path` shipped source this gate reads? */
export function inScope(path) {
  if (!ROOTS.some((r) => path.startsWith(`${r}/`))) return false;
  if (!/\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(path) || /\.d\.[mc]?ts$/.test(path)) return false;
  if (/(?:^|\/)(?:test|tests|__tests__|e2e|fixtures?|dist|node_modules|web|app|scripts|postman|bench)\//.test(path)) return false;
  if (/\.(?:test|spec|bench)\.[mc]?[jt]sx?$/.test(path) || /\.generated\./.test(path)) return false;
  return !/(?:^|\/)(?:vitest|vite|wrangler)\.[^/]*\.[mc]?[jt]s$/.test(path);
}

/**
 * SQL: a statement, or a piece of one. Upper-case keywords alone are not enough, since a
 * sentence may shout `OR`; each form here needs the structure around its keyword: a clause
 * with what follows it, an alias, a column's type, a condition joined to a column.
 */
const SQL = new RegExp(
  [
    String.raw`\b(?:SELECT|INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|ALTER\s+TABLE|PRAGMA|RETURNING|ON\s+CONFLICT|ORDER\s+BY|GROUP\s+BY|PRIMARY\s+KEY)\b`,
    String.raw`\bUPDATE\s+\w+\s+SET\b`,
    String.raw`\b(?:AFTER|BEFORE|INSTEAD\s+OF)\s+(?:INSERT|UPDATE|DELETE)\b`,
    String.raw`\b(?:CREATE|DROP)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b`,
    String.raw`\b(?:FROM|JOIN|INTO|REFERENCES)\s+[a-z_][\w.]*`,
    String.raw`\bWHERE\s+\S`,
    String.raw`\bVALUES\s*\(`,
    String.raw`\bCOALESCE\s*\(`,
    String.raw`\b(?:IS(?:\s+NOT)?|NOT)\s+NULL\b`,
    String.raw`\S\s+AS\s+[a-z_]\w*`,
    String.raw`\b[a-z_][\w.]*\s+(?:TEXT|INTEGER|REAL|BLOB)\b`,
    String.raw`\b(?:AND|OR|SET)\s+[a-z_][\w.]*\s*(?:=|<|>|!=|\bIS\b|\bIN\b|\bLIKE\b)`,
  ].join('|'),
);

/** A placeholder where SQL puts one (`vertical = ?`, `(?, ?)`), never a question's own mark. */
const SQL_PIECE = /(?:^|[=(,<>]|\bIN|\bLIKE)\s*\?(?=\s*(?:,|\)|$|AND\b|OR\b|LIMIT\b))/;
const columnList = (text) =>
  text.includes(',') && text.split(',').filter((t) => t.trim()).every((t) => /^\s*[a-z_][\w.]*\s*$/.test(t));

/** A retired word that is part of a name: a field, a path, a flag, a parameter, a header, a shape. */
const NAMES = [
  /\{[^{}]*\}/g,
  /[\w$@]+(?:[./:=#?&]+[\w$@-]*)*[./:=#?&]+(?:verticals?|engines?)\b[\w$./:=#?&-]*/gi,
  /(?<![\w-])(?:--?)?(?:verticals?|engines?)(?:[./=#:](?=[\w$/]))[\w$./:=#-]*/gi,
  /--(?:verticals?|engines?)\b/gi,
  /(?<![\w])\/[\w$:{}<>.*-]+(?:\/[\w$:{}<>.*-]*)*/g,
  /\bx-[\w-]*(?:verticals?|engines?)[\w-]*/gi,
  /\$\{[^}]*\}/g,
  /[?&](?:verticals?|engines?)=/gi,
];

/**
 * Where the retired words stand in one literal's text, after its code-shaped parts are set
 * aside. Every part set aside is blanked to spaces of its own length, so an index here is an
 * index into the text: what lets a rewrite change the words and nothing else.
 */
export function retiredSpans(text) {
  if (!/\s/.test(text.trim()) || SQL.test(text) || SQL_PIECE.test(text) || columnList(text)) return [];
  let masked = '';
  for (const seg of segments(text.replace(/\n/g, ' '))) masked += seg.prose ? seg.text : ' '.repeat(seg.text.length);
  for (const re of [...NAMES, ...KEEP]) masked = masked.replace(re, (m) => ' '.repeat(m.length));
  return [...masked.matchAll(RETIRED)].map((m) => ({ index: m.index, word: m[0] }));
}

/** The retired words in one literal's text. */
export const retiredInMessage = (text) => retiredSpans(text).map((s) => s.word);

function parse(text, path) {
  const plugins = /\.[mc]?[jt]sx$/.test(path) ? ['typescript', 'jsx'] : ['typescript'];
  return parseTypeScript(text, { sourceType: 'module', plugins, errorRecovery: true });
}

/** Every node under `node` with its parent, depth first. */
function* walk(node, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  yield [node, parent];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'comments') continue;
    if (Array.isArray(value)) for (const child of value) yield* walk(child, node);
    else if (value && typeof value === 'object') yield* walk(value, node);
  }
}

/** A literal that is not text: a module source, a key, a type, a tag's input. */
function notText(node, parent) {
  if (!parent) return false;
  switch (parent.type) {
    case 'ImportDeclaration':
    case 'ExportNamedDeclaration':
    case 'ExportAllDeclaration':
    case 'ImportExpression':
    case 'TSLiteralType':
    case 'TSExternalModuleReference':
    case 'TSImportType':
    case 'TaggedTemplateExpression':
      return true;
    case 'ObjectProperty':
    case 'ObjectMethod':
    case 'ClassProperty':
    case 'TSPropertySignature':
    case 'TSEnumMember':
      return parent.key === node && !parent.computed;
    case 'CallExpression':
      return parent.callee?.type === 'Identifier' && parent.callee.name === 'require';
    default:
      return false;
  }
}

/** The text a literal carries, a template's gaps written `${…}`. */
function textOf(node) {
  if (node.type === 'StringLiteral') return node.value;
  return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('${…}');
}

/** The literals in `source` that use a retired word, as `{ line, start, end, words, text }`. */
export function messagesIn(source, path = 'source.ts') {
  const ast = parse(source, path);
  // The allowance is a comment's, never a literal's: on the literal's line or the line above.
  const marks = new Set();
  for (const c of ast.comments ?? []) {
    if (!/outward-words-allow:\s*\S/.test(c.value)) continue;
    marks.add(c.loc.start.line);
    marks.add(c.loc.end.line + 1);
  }
  const allowed = (line) => marks.has(line);
  const found = [];
  for (const [node, parent] of walk(ast.program)) {
    if (node.type !== 'StringLiteral' && node.type !== 'TemplateLiteral') continue;
    if (notText(node, parent)) continue;
    const text = textOf(node);
    const words = retiredInMessage(text);
    if (words.length === 0 || allowed(node.loc.start.line)) continue;
    found.push({ line: node.loc.start.line, start: node.start, end: node.end, words, text: text.replace(/\s+/g, ' ').trim() });
  }
  return found;
}

/**
 * Files still saying the retired words, and how many literals each holds. Empty: every
 * server package this gate reads says app and module now, so a new literal with a retired
 * word is red unless it says why with an allow comment.
 */
export const PENDING = [];

/** Judge `files` (`{ path, source }`) against the ledger. */
export function judge(files, pending = PENDING) {
  const offences = [];
  const owed = new Map(pending.map((e) => [e.path, e.literals]));
  let held = 0;
  for (const { path, source } of files) {
    const found = messagesIn(source, path);
    const allowed = owed.get(path) ?? 0;
    owed.delete(path);
    held += Math.min(found.length, allowed);
    if (found.length > allowed) {
      offences.push(
        `${path}: ${found.length} literal(s) say a retired word, the ledger allows ${allowed}:\n` +
          found.map((f) => `  ${path}:${f.line}: ${f.words.join(', ')} — ${f.text.slice(0, 140)}`).join('\n'),
      );
    } else if (found.length < allowed) {
      offences.push(`${path}: the ledger allows ${allowed} literal(s), the file has ${found.length} — lower \`literals\`, or delete the entry once none is left`);
    }
  }
  for (const path of owed.keys()) offences.push(`${path}: a ledger entry for a file that is gone or out of scope — delete it`);
  return { offences, held };
}

/** Every file this gate reads, with its source. */
export function filesOf(root) {
  return execFileSync('git', ['ls-files', '-z', ...ROOTS], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((p) => p && inScope(p))
    .map((path) => ({ path, source: readFileSync(join(root, path), 'utf8') }));
}

if (isMainModule(import.meta.url)) {
  const root = repoRoot(import.meta.url);
  const check = process.argv.includes('--check');
  const files = filesOf(root);
  if (process.argv.includes('--ledger')) {
    for (const { path, source } of files) {
      const n = messagesIn(source, path).length;
      if (n) console.log(`  { path: '${path}', literals: ${n} },`);
    }
    process.exit(0);
  }
  const { offences, held } = judge(files);
  for (const o of offences) console.log(o);
  if (offences.length === 0) {
    console.log(
      `outward-messages: the servers say app, module and driver (D-75)` +
        (held ? `, less ${held} literal(s) the ledger still holds.` : '.'),
    );
  } else {
    console.log(
      `\noutward-messages: ${offences.length} problem(s). D-75: outward, a vertical is an app and an engine ` +
        'is a module published for reuse. A column, field, path or flag keeps the code\'s word; a message ' +
        'a person reads does not. A literal that must keep it says why with `// outward-words-allow: <reason>`.',
    );
    if (check) process.exit(1);
  }
}
