import { ImapSyntaxError } from './errors.js';
import type { Meter } from './glob.js';

/** A piece of a command as the reader frames it: text between literals, and a literal's bytes. */
export type Part = string | Uint8Array;

export type Token =
  | { t: 'atom'; v: string }
  | { t: 'string'; v: string }
  | { t: 'literal'; v: Uint8Array }
  | { t: 'list'; v: Token[] }
  | { t: 'nil' };

export interface ParsedCommand {
  tag: string;
  /** Upper-cased; empty for a line that is a tag alone (`DONE` ends an IDLE). After a `UID` prefix, the command that followed it. */
  name: string;
  uid: boolean;
  args: Token[];
}

/** The deepest list a command may nest. A parser written as recursion must not be handed the stack's depth. */
export const MAX_DEPTH = 16;
export const MAX_TAG = 64;

/** A tag the server will echo: no character that could make the answer read as something else. */
export const validTag = (tag: string): boolean => tag !== '' && tag.length <= MAX_TAG && !/[+*"(){%\\\]]|[\x00-\x20\x7f]/.test(tag);

const isControl = (code: number) => code < 0x20 || code === 0x7f;

/** Reads one command from the parts the reader framed. Throws `ImapSyntaxError`, carrying the tag when it was read. */
export function parseCommand(parts: readonly Part[], meter?: Meter): ParsedCommand {
  return new Scanner(parts, meter).command();
}

class Scanner {
  private i = 0;
  private pos = 0;
  private tag: string | null = null;

  constructor(
    private readonly parts: readonly Part[],
    private readonly meter?: Meter,
  ) {}

  private tick(): void {
    if (this.meter) this.meter.steps++;
  }

  private fail(message: string): never {
    throw new ImapSyntaxError(message, this.tag);
  }

  /** The text part under the cursor, or null where a literal (or the end) is. */
  private text(): string | null {
    const p = this.parts[this.i];
    return typeof p === 'string' ? p : null;
  }

  private peek(): string | undefined {
    return this.text()?.[this.pos];
  }

  /** True at the end of the text part: the command ends or a literal follows. */
  private atBreak(): boolean {
    const t = this.text();
    return t === null || this.pos >= t.length;
  }

  private done(): boolean {
    return this.atBreak() && this.i >= this.parts.length - 1;
  }

  private skipSpaces(): void {
    while (this.peek() === ' ') (this.pos++, this.tick());
  }

  /** Moves from the end of a text part over the literal to the text after it. */
  private takeLiteral(): Token | null {
    if (!this.atBreak()) return null;
    const lit = this.parts[this.i + 1];
    if (!(lit instanceof Uint8Array)) return null;
    this.i += 2;
    this.pos = 0;
    if (typeof this.parts[this.i] !== 'string') this.fail('a literal must be followed by the rest of the line');
    return { t: 'literal', v: lit };
  }

  command(): ParsedCommand {
    const tag = this.word();
    if (!validTag(tag)) this.fail('bad tag');
    this.tag = tag;
    this.skipSpaces();
    let name = this.word().toUpperCase();
    if (!/^[A-Z]*$/.test(name)) this.fail('bad command');
    let uid = false;
    if (name === 'UID' && !this.done()) {
      this.skipSpaces();
      name = this.word().toUpperCase();
      if (!/^[A-Z]+$/.test(name)) this.fail('bad command');
      uid = true;
    }
    const args: Token[] = [];
    for (;;) {
      this.skipSpaces();
      if (this.done()) break;
      args.push(this.value(0));
    }
    return { tag, name, uid, args };
  }

  /** Characters up to the next space or the end of this text part. */
  private word(): string {
    const t = this.text() ?? '';
    const start = this.pos;
    while (this.pos < t.length && t[this.pos] !== ' ') (this.pos++, this.tick());
    return t.slice(start, this.pos);
  }

  private value(depth: number): Token {
    const lit = this.takeLiteral();
    if (lit) return lit;
    const c = this.peek();
    if (c === undefined) this.fail('unexpected end of command');
    if (c === '"') return this.quoted();
    if (c === '(') return this.list(depth + 1);
    const atom = this.atom();
    return atom.toUpperCase() === 'NIL' ? { t: 'nil' } : { t: 'atom', v: atom };
  }

  private list(depth: number): Token {
    if (depth > MAX_DEPTH) this.fail('list nested too deep');
    this.pos++;
    const items: Token[] = [];
    for (;;) {
      this.tick();
      this.skipSpaces();
      if (this.peek() === ')') {
        this.pos++;
        return { t: 'list', v: items };
      }
      if (this.done()) this.fail('unclosed list');
      items.push(this.value(depth));
    }
  }

  private quoted(): Token {
    const t = this.text()!;
    this.pos++;
    let v = '';
    for (;;) {
      if (this.pos >= t.length) this.fail('unterminated quoted string');
      this.tick();
      const c = t[this.pos++]!;
      if (c === '"') return { t: 'string', v };
      if (isControl(c.charCodeAt(0))) this.fail('control character in a quoted string');
      if (c === '\\') {
        const e = t[this.pos++];
        if (e !== '"' && e !== '\\') this.fail('bad escape in a quoted string');
        v += e;
      } else v += c;
    }
  }

  /** An atom, with a `[section]` kept whole: it may hold spaces, parentheses and quoted strings. */
  private atom(): string {
    const t = this.text()!;
    const start = this.pos;
    while (this.pos < t.length) {
      this.tick();
      const c = t[this.pos]!;
      if (c === ' ' || c === '(' || c === ')' || c === '"') break;
      if (isControl(c.charCodeAt(0))) this.fail('control character');
      if (c === '[') {
        this.pos++;
        for (;;) {
          if (this.pos >= t.length) this.fail('unclosed section');
          this.tick();
          const d = t[this.pos++]!;
          if (isControl(d.charCodeAt(0))) this.fail('control character');
          if (d === ']') break;
          if (d === '"') {
            for (;;) {
              if (this.pos >= t.length) this.fail('unclosed section');
              this.tick();
              const q = t[this.pos++]!;
              // Nothing a client sends inside a section may be a control character, escaped or not: it is echoed.
              if (isControl(q.charCodeAt(0))) this.fail('control character');
              if (q === '\\') {
                const e = t[this.pos++];
                if (e === undefined || isControl(e.charCodeAt(0))) this.fail('control character');
              } else if (q === '"') break;
            }
          }
        }
        continue;
      }
      this.pos++;
    }
    if (this.pos === start) this.fail('unexpected character');
    return t.slice(start, this.pos);
  }
}
