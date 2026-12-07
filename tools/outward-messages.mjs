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
 * router, the app host and the kernel with its adapters. A template literal is read whole,
 * with each `${…}` as a gap. It applies the manual's own rules (`KEEP`): a code span,
 * a URL, a quoted mention and the senses D-75 does not retire pass. On top of those, the
 * shapes only code has:
 *
 * - **SQL.** A literal holding an upper-case SQL keyword, a `?` placeholder or nothing but a
 *   column list is a statement or a piece of one, and its `vertical` is a column
 *   (`SELECT vertical FROM scopes`). Column names keep the code's words, as the code does.
 * - **A name, not a word.** `substrat.vertical`, `/verticals/:slug`, `--vertical`,
 *   `?vertical=`, `x-substrat-vertical`, `{ vertical, scope }`: a field, a path, a flag, a
 *   parameter, a header, a shape. A joiner counts only when a name follows it, so a sentence
 *   that ends on the word (`redeploy the vertical.`) is still read.
 * - **Not text at all.** An import source, an object key, a type, a tagged template, and a
 *   literal with no whitespace (an identifier, an event type, a slug).
 *
 * A literal that must keep the word says why, on its line or the line above:
 * `// outward-words-allow: <reason>`.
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

/** The servers whose words are read. */
export const ROOTS = [
  'apps/control-plane',
  'apps/router',
  'apps/vertical-egress',
  'packages/adapter-cloudflare',
  'packages/adapter-sqlite',
  'packages/contracts',
  'packages/control-plane-api',
  'packages/control-plane-client',
  'packages/kernel',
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

/** An upper-case SQL keyword: the literal is a statement, or a piece of one. */
const SQL = /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|PRAGMA|FROM|WHERE|JOIN|VALUES|SET|AND|OR|ON CONFLICT|ORDER BY|GROUP BY|IS NULL|NOT NULL|COALESCE|RETURNING|AS|TEXT|INTEGER|REAL|BLOB|PRIMARY KEY|REFERENCES)\b/;

/** A placeholder or a column list: a piece of a statement with no keyword in it. */
const SQL_PIECE = /=\s*\?|\?\s*(?:,|\)|$)/;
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
  const lines = source.split('\n');
  const allowed = (line) => /outward-words-allow:\s*\S/.test(`${lines[line - 1] ?? ''}\n${lines[line - 2] ?? ''}`);
  const found = [];
  for (const [node, parent] of walk(parse(source, path).program)) {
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
 * Files still saying the retired words, and how many literals each holds. Grouped by area:
 * the PR that converts an area deletes its group.
 */
export const PENDING = [
  // The kernel, its contracts and both adapters. The adapters' HostAdmin sentences are one
  // contract the shared suites hold on both, so they move together.
  { path: 'packages/adapter-cloudflare/src/control-plane-do.ts', literals: 12 },
  { path: 'packages/adapter-cloudflare/src/directory-copy-reference.ts', literals: 1 },
  { path: 'packages/adapter-cloudflare/src/directory-split-inventory.ts', literals: 2 },
  { path: 'packages/adapter-cloudflare/src/host.ts', literals: 43 },
  { path: 'packages/adapter-cloudflare/src/route-resolver.ts', literals: 4 },
  { path: 'packages/adapter-cloudflare/src/scope-do.ts', literals: 1 },
  { path: 'packages/adapter-sqlite/src/index.ts', literals: 35 },
  { path: 'packages/adapter-sqlite/src/local-relay-router.ts', literals: 3 },
  { path: 'packages/adapter-sqlite/src/vertical-broker.ts', literals: 5 },
  { path: 'packages/contracts/src/ci.ts', literals: 2 },
  { path: 'packages/contracts/src/connections.ts', literals: 1 },
  { path: 'packages/contracts/src/deploy.ts', literals: 3 },
  { path: 'packages/contracts/src/entitlement-namespace.ts', literals: 2 },
  { path: 'packages/contracts/src/manifest.ts', literals: 1 },
  { path: 'packages/contracts/src/model.ts', literals: 1 },
  { path: 'packages/contracts/src/openapi.ts', literals: 1 },
  { path: 'packages/contracts/src/operations.ts', literals: 6 },
  { path: 'packages/contracts/src/outside-connector-release.ts', literals: 1 },
  { path: 'packages/contracts/src/peer-transport.ts', literals: 4 },
  { path: 'packages/contracts/src/registry.ts', literals: 1 },
  { path: 'packages/contracts/src/scope-store-proof.ts', literals: 1 },
  { path: 'packages/contracts/src/scope-types.ts', literals: 3 },
  { path: 'packages/contracts/src/script-names.ts', literals: 2 },
  { path: 'packages/contracts/src/seam.ts', literals: 1 },
  { path: 'packages/contracts/src/vertical-connector.ts', literals: 1 },
  { path: 'packages/kernel/src/attachment-sweep.ts', literals: 1 },
  { path: 'packages/kernel/src/connect-links.ts', literals: 1 },
  { path: 'packages/kernel/src/connector-revoke.ts', literals: 2 },
  { path: 'packages/kernel/src/delivery-contract.ts', literals: 1 },
  { path: 'packages/kernel/src/findings.ts', literals: 1 },
  { path: 'packages/kernel/src/install-receipts.ts', literals: 2 },
  { path: 'packages/kernel/src/live-read.ts', literals: 1 },
  { path: 'packages/kernel/src/peer.ts', literals: 4 },
  { path: 'packages/kernel/src/platform-sweep.ts', literals: 2 },
  { path: 'packages/kernel/src/promote-review.ts', literals: 3 },
  { path: 'packages/kernel/src/release-within-major.ts', literals: 1 },
  { path: 'packages/kernel/src/reserved-roles.ts', literals: 1 },
  { path: 'packages/kernel/src/scope-record.ts', literals: 1 },
  { path: 'packages/kernel/src/scope-types.ts', literals: 2 },
  { path: 'packages/kernel/src/stale-scopes.ts', literals: 1 },
  { path: 'packages/kernel/src/store-driver-releases.ts', literals: 1 },
  { path: 'packages/kernel/src/store-proof.ts', literals: 1 },
  { path: 'packages/kernel/src/system-switch-record.ts', literals: 1 },
  { path: 'packages/kernel/src/vertical-events.ts', literals: 4 },
  { path: 'packages/kernel/src/vertical-scope-stores.ts', literals: 1 },

  // The control plane: its worker and the API it serves.
  { path: 'apps/control-plane/src/connector-scripts.ts', literals: 1 },
  { path: 'apps/control-plane/src/connectors.ts', literals: 1 },
  { path: 'apps/control-plane/src/relay-caller.ts', literals: 1 },
  { path: 'apps/control-plane/src/reviews.ts', literals: 2 },
  { path: 'apps/control-plane/src/worker.ts', literals: 23 },
  { path: 'packages/control-plane-api/src/api.ts', literals: 44 },
  { path: 'packages/control-plane-api/src/attachment-sweep.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/connect-links.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/connect-url.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/connection-binding-relay.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/connection-choice.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/connection-relay.ts', literals: 4 },
  { path: 'packages/control-plane-api/src/cross-vertical.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/deploy.ts', literals: 6 },
  { path: 'packages/control-plane-api/src/directory-lake-reads.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/email-intent.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/keyed-connector-calls.ts', literals: 2 },
  { path: 'packages/control-plane-api/src/lake-gateway.ts', literals: 2 },
  { path: 'packages/control-plane-api/src/platform-drain.ts', literals: 8 },
  { path: 'packages/control-plane-api/src/platform-entry.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/provision-reconcile-intent.ts', literals: 1 },
  { path: 'packages/control-plane-api/src/scope-copy-backfill.ts', literals: 3 },
  { path: 'packages/control-plane-api/src/store-releases.ts', literals: 6 },
  { path: 'packages/control-plane-api/src/vertical-client.ts', literals: 42 },
  { path: 'packages/control-plane-api/src/vertical-connectors.ts', literals: 12 },
  { path: 'packages/control-plane-api/src/wire-upload.ts', literals: 2 },
];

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
