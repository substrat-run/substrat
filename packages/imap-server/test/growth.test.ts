/**
 * One test for every entry that takes bytes a stranger chose: hostile inputs of growing size, and the
 * work done — counted in steps where each loop examines a byte, never in time — held to about linear.
 * Quadruple the input and the steps may not more than quintuple, and may never pass a fixed multiple of
 * the input. A new parser entry belongs in this table; docs in the pull request list what each one meets.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CommandReader,
  decodeMailboxName,
  matchGlob,
  parseAddresses,
  parseCommand,
  parseFetchItems,
  parseMessage,
  parseSequenceSet,
  type Meter,
  type ParseMeter,
} from '../src/index.js';

const enc = new TextEncoder();
const crlf = (s: string) => enc.encode(s.replace(/\n/g, '\r\n'));
const SIZES = [2000, 8000, 32000];
const MAX_MULTIPLE = 24;

const big = { maxLine: 1 << 20, maxLiteral: () => 1 << 20, maxCommand: 4 << 20, maxLiterals: 8 };

const swallow = (f: () => unknown) => {
  try {
    f();
  } catch {
    // A refusal is an answer: what is held is the work it took to give it.
  }
};
const steps = (f: (m: Meter) => unknown): number => {
  const m: Meter = { steps: 0 };
  swallow(() => f(m));
  return m.steps;
};

/** Hostile families: name, and the work done on an input of about n bytes. */
const FAMILIES: Record<string, (n: number) => number> = {
  'reader: pipelined commands in one push': (n) => {
    const r = new CommandReader(big);
    r.push(enc.encode('a NOOP\r\n'.repeat(Math.ceil(n / 8))));
    return r.work;
  },
  'reader: one long line, a byte at a time': (n) => {
    const r = new CommandReader(big);
    for (const b of enc.encode('a ' + 'x'.repeat(n) + '\r\n')) r.push(new Uint8Array([b]));
    return r.work;
  },
  'reader: a literal in small chunks': (n) => {
    const r = new CommandReader(big);
    r.push(enc.encode(`a X {${n}+}\r\n`));
    for (let i = 0; i < n; i += 100) r.push(new Uint8Array(Math.min(100, n - i)));
    return r.work;
  },
  'reader: a line of CRs': (n) => {
    const r = new CommandReader(big);
    for (let i = 0; i < n; i += 50) r.push(enc.encode('\r'.repeat(50)));
    return r.work;
  },
  'parseCommand: quoted escapes': (n) => steps((m) => parseCommand([`a LOGIN "${'\\"'.repeat(n / 2)}" x`], m)),
  'parseCommand: nested lists': (n) => steps((m) => parseCommand([`a X ${'('.repeat(n)}`], m)),
  'parseCommand: a section padded with spaces': (n) => steps((m) => parseCommand([`a FETCH 1 BODY[${' '.repeat(n)}]`], m)),
  'parseCommand: quotes inside a section': (n) => steps((m) => parseCommand([`a FETCH 1 BODY[HEADER.FIELDS ("${'\\"'.repeat(n / 2)}")]`], m)),
  'parseCommand: many quoted strings inside a section': (n) => steps((m) => parseCommand([`a FETCH 1 BODY[HEADER.FIELDS (${'"a" '.repeat(n / 4)})]`], m)),
  'parseCommand: many atoms': (n) => steps((m) => parseCommand([`a X ${'a '.repeat(n / 2)}`], m)),
  'parseFetchItems: long names with escapes': (n) => {
    const name = `"${'\\"'.repeat(n / 120)}"`;
    return steps((m) => parseFetchItems({ t: 'atom', v: `BODY[HEADER.FIELDS (${Array(60).fill(name).join(' ')})]` }, m));
  },
  'parseFetchItems: a quoted name that never ends': (n) => steps((m) => parseFetchItems({ t: 'atom', v: `BODY[HEADER.FIELDS ("${'\\"'.repeat(n / 2)})]` }, m)),
  'parseFetchItems: more names than allowed': (n) => steps((m) => parseFetchItems({ t: 'atom', v: `BODY[HEADER.FIELDS (${'"\\"" '.repeat(n / 5)})]` }, m)),
  'decodeMailboxName: shifts': (n) => steps((m) => decodeMailboxName('&AOQ-'.repeat(n / 5), m)),
  'decodeMailboxName: a shift that never ends': (n) => steps((m) => decodeMailboxName('&' + 'A'.repeat(n), m)),
  'parseSequenceSet: many parts': (n) => steps((m) => parseSequenceSet('1,'.repeat(n / 2) + '1', m)),
  'matchGlob: wildcards against a long name': (n) => steps((m) => matchGlob('*a'.repeat(8) + 'b', 'a'.repeat(n), m)),
  'parseAddresses: angle brackets': (n) => steps((m) => parseAddresses('<'.repeat(n), m)),
  'parseAddresses: comments': (n) => steps((m) => parseAddresses('('.repeat(n), m)),
  'parseAddresses: quotes': (n) => steps((m) => parseAddresses('"'.repeat(n), m)),
  'parseAddresses: a long list': (n) => steps((m) => parseAddresses('a@b, '.repeat(n / 5), m)),
  'parseAddresses: escapes': (n) => steps((m) => parseAddresses('"' + '\\'.repeat(n), m)),
  'parseMessage: many parts, no blank line': (n) => meter(crlf('Content-Type: multipart/mixed; boundary=b\n\n' + '--b\nX: y\n'.repeat(n / 9) + '--b--\n')),
  'parseMessage: a boundary that nearly matches': (n) =>
    meter(crlf(`Content-Type: multipart/mixed; boundary="${'a'.repeat(70)}"\n\n` + `--${'a'.repeat(69)}x\n`.repeat(n / 73))),
  'parseMessage: a boundary too long to use': (n) => meter(crlf(`Content-Type: multipart/mixed; boundary="${'a'.repeat(n / 2)}"\n\n` + `--${'a'.repeat(n / 2 - 1)}x\n`.repeat(2))),
  'parseMessage: messages inside messages': (n) => {
    let m = 'x\n';
    for (let i = 0; i < n / 60; i++) m = `Content-Type: message/rfc822\n\n${m}`;
    return meter(crlf(m));
  },
  'parseMessage: one very long header': (n) => meter(crlf('To: ' + 'a@b, '.repeat(n / 5) + '\n\nbody')),
  'parseMessage: many short headers': (n) => meter(crlf('X-A: 1\n'.repeat(n / 7) + '\nbody')),
};

function meter(raw: Uint8Array): number {
  const m: ParseMeter = { parts: 0, scanned: 0, delimiters: 0 };
  swallow(() => parseMessage(raw, m));
  return m.scanned;
}

describe('hostile inputs of growing size cost about as much as they weigh', () => {
  it.each(Object.entries(FAMILIES))('%s', (_name, run) => {
    const cost = SIZES.map(run);
    for (let i = 1; i < SIZES.length; i++) expect(cost[i]!).toBeLessThanOrEqual(5 * Math.max(cost[i - 1]!, 1));
    expect(cost.at(-1)!).toBeLessThanOrEqual(MAX_MULTIPLE * SIZES.at(-1)!);
  });
});

/**
 * A pattern's cost cannot be counted from inside, so it is held from outside: how many times a run hands a
 * pattern a long string. `exec` is spied on (`test`, `match`, `matchAll`, `replace` and `split` reach it
 * too, and the spy keeps the engine off its unobservable fast path). A tokenizer written as a lazy pattern
 * over the whole input, the old HEADER.FIELDS list, is handed the input once per name, or once and
 * backtracks quadratically inside it; either way a run that hands more than a few patterns a long string
 * is refused. Cutting by hand and testing only what was cut leaves every pattern a short string.
 * Not held: the message model's header patterns, which meet strings as long as a header value by design
 * (bounded by MAX_HEADER_VALUE; patterns.test lists each with its reason). An address list is held too,
 * so a split by one pattern over the whole list is refused.
 */
const LONG = 1024;
const longCalls = (run: (n: number) => number, n: number): number => {
  let long = 0;
  const real = RegExp.prototype.exec;
  vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, s: string) {
    if (String(s).length > LONG) long++;
    return real.call(this, s);
  });
  try {
    run(n);
  } finally {
    vi.restoreAllMocks();
  }
  return long;
};
// How many long strings one run may hand to a pattern: the FETCH item's own `BODY[...]` match is one.
const BUDGET = (name: string): number | null => (name.startsWith('parseMessage') ? null : name.startsWith('parseAddresses') ? 3 : name.startsWith('parseFetchItems') ? 1 : 2);

describe('a pattern is never handed a long hostile input more than a few times', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each(Object.entries(FAMILIES).filter(([name]) => BUDGET(name) !== null))('%s', (name, run) => {
    for (const n of SIZES) expect(longCalls(run, n)).toBeLessThanOrEqual(BUDGET(name)!);
  });
});
