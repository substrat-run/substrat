#!/usr/bin/env node
/**
 * The outward-words checkpoint (D-75).
 *
 * D-75 fixes five concepts — scope, module, app, store and dependency — and retires the
 * nouns that named shipped code by kind: *vertical* is an app, an *engine* is a module
 * published for reuse, a *store kind* is a driver, and a connector is a module with a
 * network part whoever wrote it, so *first-party connector* and *vertical-defined
 * connector* name nothing. The rename is OUTWARD only: package names, manifest fields,
 * directory names and code keep the old words, and so does every link target and every
 * code span on a page. The record closed on "nothing enforces this yet"; this is the
 * thing that enforces it on the published manual.
 *
 * It reads the PROSE of every living page under `apps/docs`: headings, paragraphs, lists,
 * tables, a frontmatter `title:` or `description:`. It never reads a fenced block, an
 * inline code span, a link target, an HTML or Vue tag, a URL or a `{#anchor}`, because
 * those are where the code's words belong. A generated page is read like any other: its
 * words come from its producer (`tools/problem-codes-emit.mts`, `tools/agent-rules-emit.mts`
 * and the template's `AGENTS.md`), so a refusal there is fixed in the producer and re-emitted.
 * Not read at all: `changelog/` and `book/`, which are dated records. A week's entry says
 * what that week said, and a book edition is rewritten whole, never page by page.
 *
 * Mentioning a retired word is not using it: a word in italics or quotes (`*vertical*`,
 * "engine") passes, which is how the glossary names what it retires. So do the senses
 * D-75 does not retire — *vertical SaaS* and *vertical software* (a market), a search or
 * rules engine (not ours) — and package names written without a code span
 * (`vertical-host`, `engine-workorder`).
 *
 *   node tools/docs-outward-words.mjs            # report, exit 0
 *   node tools/docs-outward-words.mjs --check    # CI: exit 1 on a retired word in prose
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = join(ROOT, 'apps/docs');

/** Directories under apps/docs that hold dated records, read by nobody here. */
export const DATED = ['changelog', 'book'];

/**
 * What a line protects from being read as prose: the places the code's words live.
 * Order matters only for overlap; the first to match at a position wins.
 */
const PROTECTED = [
  /``[^`]+``/y, // a double-backtick code span
  /`[^`]*`/y, // a code span
  /<!--.*?-->/y, // an HTML comment on one line
  /<\/?[A-Za-z][^>]*>/y, // an HTML or Vue tag, attributes included
  /\]\([^)]*\)/y, // a link target
  /^\[[^\]]+\]:\s*\S+.*$/y, // a reference definition
  /\{#[^}]*\}/y, // an explicit heading anchor
  /https?:\/\/[^\s)>\]]+/y, // a bare URL
];

/**
 * Split one line into prose and protected pieces. Concatenating every piece's text gives
 * the line back unchanged, which is what lets a rewrite edit the prose pieces alone.
 */
export function segments(line) {
  const out = [];
  let prose = '';
  let i = 0;
  outer: while (i < line.length) {
    for (const re of PROTECTED) {
      re.lastIndex = i;
      const m = re.exec(line);
      if (m && m[0].length > 0) {
        if (prose) out.push({ text: prose, prose: true });
        prose = '';
        out.push({ text: m[0], prose: false });
        i += m[0].length;
        continue outer;
      }
    }
    prose += line[i];
    i += 1;
  }
  if (prose) out.push({ text: prose, prose: true });
  return out;
}

/**
 * Every line of a markdown file, labelled by what it is: `fence` (inside a fenced block,
 * or the fence itself), `meta` (frontmatter, not readable), `meta-prose` (a frontmatter
 * `title:` or `description:`, whose value is prose) or `body`.
 */
export function classify(markdown) {
  const lines = markdown.split('\n');
  const out = [];
  let i = 0;
  if (lines[0] === '---') {
    out.push({ line: lines[0], kind: 'meta' });
    for (i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line === '---') {
        out.push({ line, kind: 'meta' });
        i++;
        break;
      }
      out.push({ line, kind: /^(title|description):/.test(line) ? 'meta-prose' : 'meta' });
    }
  }
  let fence = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push({ line, kind: 'fence' });
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
      continue;
    }
    if (open) {
      fence = open[1];
      out.push({ line, kind: 'fence' });
      continue;
    }
    out.push({ line, kind: 'body' });
  }
  return out;
}

/**
 * A use of a retired word D-75 leaves alone. Each is matched against the prose and its
 * span is blanked before the retired words are looked for.
 */
export const KEEP = [
  // A mention, not a use: the word in italics or quotes.
  /(?<![*\w])(\*|_)(verticals?|engines?|store kinds?|vertical-defined connectors?|first-party connectors?)\1(?![*\w])/gi,
  /["“‘'](verticals?|engines?|store kinds?)["”’']/gi,
  // The market D-75 says "vertical" describes.
  /\bvertical[ -](SaaS|software|business(es)?|markets?|industr(y|ies)|B2B|apps? market)\b/gi,
  // Package and skill names written without a code span.
  /@substrat-run\/[\w-]+/g,
  /\bvertical-(host|auth|egress)\b/gi,
  /\bnew-vertical\b/g,
  /\bengine-(workorder|invoicing|booking|protocol|invites|metering|absence|notifications|assistant)\b/g,
  // Engines that are not ours.
  /\b(search|rules?|workflow|template|templating|game|query|storage|database|JavaScript|JS|V8|rendering|render|inference|regex|SQL|SQLite|policy|layout|evaluation|relationship-tuple|tuple|Rails)\*{0,2}[ -]engines?\b/gi,
  /\bengineer(s|ing|ed)?\b/gi,
  // Product names: Cloudflare's Workers Analytics Engine, ServiceNow App Engine.
  /\b(Analytics|App) Engines?\b/g,
];

/** The words D-75 retires from outward text. */
export const RETIRED = /\b(verticals?|engines?|store kinds?|first-party connectors?|vertical-defined connectors?)\b/gi;

/** The retired words used in one piece of prose, after the kept uses are blanked. */
export function retiredIn(prose) {
  let text = prose;
  for (const re of KEEP) text = text.replace(re, (m) => ' '.repeat(m.length));
  return [...text.matchAll(RETIRED)].map((m) => m[0]);
}

/** Every retired word in a page's prose, with its 1-based line. */
export function offences(markdown) {
  const found = [];
  classify(markdown).forEach(({ line, kind }, i) => {
    if (kind === 'fence' || kind === 'meta') return;
    const text = kind === 'meta-prose' ? line.replace(/^(title|description):/, '') : line;
    for (const seg of segments(text)) {
      if (!seg.prose) continue;
      for (const word of retiredIn(seg.text)) found.push({ line: i + 1, word, text: line.trim() });
    }
  });
  return found;
}

/** The living pages: every `.md` under apps/docs outside the dated directories. */
export function livingPages(docs = DOCS) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'test') continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (dir === docs && DATED.includes(name)) continue;
        walk(path);
      } else if (name.endsWith('.md') && name !== 'CHANGELOG.md') out.push(path);
    }
  };
  walk(docs);
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let total = 0;
  for (const path of livingPages()) {
    for (const o of offences(readFileSync(path, 'utf8'))) {
      total += 1;
      console.log(`${relative(ROOT, path)}:${o.line}: "${o.word}" — ${o.text.slice(0, 140)}`);
    }
  }
  if (total === 0) {
    console.log('docs-outward-words: the manual says app, module and driver (D-75).');
  } else {
    console.log(
      `\ndocs-outward-words: ${total} retired word(s) in the manual's prose. D-75: outward, a vertical ` +
        'is an app, an engine is a module published for reuse, a store kind is a driver. Keep the ' +
        'code\'s word inside a code span, or name the word in italics to mention it.',
    );
    if (check) process.exit(1);
  }
}
