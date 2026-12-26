/**
 * Every regular expression in `src/`, each with the reason it is linear. A pattern's cost cannot be counted
 * from inside a run, and one quadratic call is invisible to the step meters and to the long-call count in
 * growth.test, so a new pattern has to be seen at review instead: this fails until it is listed here with
 * the reason it cannot backtrack, and fails again when a listed one goes. The scan is a heuristic over the
 * source text (a literal after an operator or bracket), so it also refuses `new RegExp(`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url);
const LITERAL = /(?<![\w)\]'"`<\/])\/(?![\/*\s])((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\/\\\n\[])+)\/([dgimsuy]*)(?![\w])/g;

const FLAT = 'one character class, repeated once or not at all: no alternation, no nesting';
const BOUNDED = 'anchored at the start, every repetition bounded or over a class its neighbour excludes';
const SHORT = 'run on a short token, never on a line';

/** file: pattern → why it cannot backtrack badly. */
const REVIEWED: Record<string, string> = {
  'fetch.ts: /^BODY(\\.PEEK)?\\[([^\\]]*)\\](?:<(\\d{1,10})\\.(\\d{1,10})>)?$/i': BOUNDED,
  'fetch.ts: /^(?:(?:[1-9]\\d*)(?:\\.[1-9]\\d*)*(?:\\.(HEADER\\.FIELDS\\.NOT|HEADER\\.FIELDS|HEADER|TEXT|MIME))?|(HEADER\\.FIELDS\\.NOT|HEADER\\.FIELDS|HEADER|TEXT))?$/i': `${SHORT} (the section's prefix: digits and dots, a dot ends each group)`,
  'fetch.ts: /^HEADER\\.FIELDS/i': 'a literal prefix',
  'fetch.ts: /^[^\\s"()\\\\]+$/': `${FLAT}; ${SHORT}`,
  'fetch.ts: /["\\\\]/g': `${FLAT}; ${SHORT}`,
  'fetch.ts: /[^\\x20-\\x7e]/': FLAT,
  'glob.ts: /[*%]{2,}/g': FLAT,
  'glob.ts: /[*%]/g': FLAT,
  'handler.ts: /[\\\\"]/g': FLAT,
  'handler.ts: /^[0-9*:,]+$/': FLAT,
  'handler.ts: /^[A-Z.]+$/': FLAT,
  'mime.ts: /\\r?\\n[ \\t]+/g': 'a line break then a class: one way to match at each position',
  'mime.ts: /\\r?\\n$/': 'one optional character, anchored at the end',
  'mime.ts: /[\\s\\x00-\\x1f]/': FLAT,
  'mime.ts: /\\\\(.)/g': 'a backslash then one character',
  'mime.ts: /^[\\w.+-]+$/': `${FLAT}; ${SHORT}`,
  'mime.ts: /^(.*?)<([^<>]*)>\\s*$/s': 'a lazy prefix, then a class that cannot contain `<`: each start is tried once, bounded by the address item, which MAX_HEADER_VALUE bounds',
  'mime.ts: /^"|"$/g': 'two anchored alternatives of one character',
  'mime.ts: /[^\\x20-\\x7e]/': FLAT,
  'mime.ts: /[\\\\"]/g': FLAT,
  'mime.ts: /^((?:\\d+\\.)*\\d+)?\\.?(HEADER\\.FIELDS\\.NOT|HEADER\\.FIELDS|HEADER|TEXT|MIME)?$/i': `${SHORT} (a section's prefix)`,
  'login-limit.ts: /^\\[|\\]$/g': 'two anchored single characters',
  'login-limit.ts: /%.*$/': 'one literal, then the rest of the line taken once: the first `%` matches and nothing is retried',
  'login-limit.ts: /^::ffff:(\\d{1,3}(?:\\.\\d{1,3}){3})$/': BOUNDED,
  'reader.ts: /\\{(\\d{1,10})(\\+?)\\}$/': 'a bounded class between braces at the end of a line; each `{` is tried once and fails within 12 characters',
  'reader.ts: /^(\\S{1,64}) (\\S+)(?: (\\S+))?/': 'anchored, the first run bounded at 64, the others over a class their neighbour excludes',
  'sequence.ts: /^(\\d{1,10}|\\*)(?::(\\d{1,10}|\\*))?$/': `${BOUNDED}; ${SHORT} (one comma-separated part)`,
  'tokens.ts: /[+*"(){%\\\\\\]]|[\\x00-\\x20\\x7f]/': 'two flat classes',
  'tokens.ts: /^[A-Z]*$/': `${FLAT}; ${SHORT}`,
  'tokens.ts: /^[A-Z]+$/': `${FLAT}; ${SHORT}`,
  'utf7.ts: /^[A-Za-z0-9+,]+$/': FLAT,
  'utf7.ts: /[\\x00-\\x7f]/': FLAT,
  'utf7.ts: /=+$/': 'a run of one character at the end: linear for a string that is the shifted part only, which MAX_MAILBOX_NAME bounds',
};

const found = (): string[] => {
  const out: string[] = [];
  for (const f of readdirSync(SRC).filter((n) => n.endsWith('.ts') && !n.endsWith('.d.ts'))) {
    for (const line of readFileSync(new URL(f, SRC), 'utf8').split('\n')) {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
      for (const m of line.matchAll(LITERAL)) out.push(`${f}: /${m[1]}/${m[2]}`);
    }
  }
  return out;
};

describe('every pattern in src is listed with the reason it is linear', () => {
  it('lists no pattern that is not there, and misses none that is', () => {
    expect([...new Set(found())].sort()).toEqual(Object.keys(REVIEWED).sort());
  });

  it('builds no pattern from a string', () => {
    for (const f of readdirSync(SRC).filter((n) => n.endsWith('.ts'))) expect(readFileSync(new URL(f, SRC), 'utf8'), f).not.toMatch(/new RegExp\(|RegExp\(/);
  });
});
