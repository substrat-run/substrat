import { ImapSyntaxError } from './errors.js';
import { parseCommand, type ParsedCommand, type Part } from './tokens.js';

export interface ReaderLimits {
  /** The longest line, CRLF not counted. Before sign-in a client needs far less than after. */
  maxLine: number;
  /** The largest literal the command may carry, asked as each one is announced: the command's upper-cased name (after a `UID`) and the literal's index. */
  maxLiteral(command: string, index: number): number;
  /** The most bytes one command may hold, lines and literals together: what is kept in memory for it. */
  maxCommand: number;
  /** The most literals one command may carry. */
  maxLiterals: number;
}

export type ReaderEvent =
  | { kind: 'command'; command: ParsedCommand }
  /** A synchronising literal was announced and is within the limits: write `+ ` and the client sends it. */
  | { kind: 'continue' }
  /**
   * The client sent something the server will not take. `fatal` ends the connection (`* BYE` and close),
   * since the bytes that follow cannot be told from the next command; otherwise answer `<tag> BAD <text>` (`NO [TOOBIG] <text>` for TOOBIG)
   * and carry on.
   */
  | { kind: 'reject'; tag: string | null; code: 'BAD' | 'TOOBIG'; text: string; fatal: boolean };

const LITERAL_SUFFIX = /\{(\d{1,10})(\+?)\}$/;
const dec = new TextDecoder();

type Mode = { m: 'line' } | { m: 'literal'; need: number; got: Uint8Array[]; have: number } | { m: 'dead' };

/**
 * Frames a client's bytes into commands, however they are split, and never holds more than its
 * limits allow: the bytes come from the open internet. Pure and synchronous, so it holds nothing
 * across a sleep that the caller does not keep: `pending` says when it holds a partial command.
 */
export class CommandReader {
  private buf = new Uint8Array(0);
  private parts: Part[] = [];
  private literals = 0;
  private bytes = 0;
  private mode: Mode = { m: 'line' };

  constructor(private readonly limits: ReaderLimits) {}

  /** Whether bytes of a command are held: a partial line, or a literal in flight. */
  get pending(): boolean {
    return this.heldBytes > 0 || this.parts.length > 0 || this.mode.m === 'literal';
  }

  /** The bytes held for a partial command. */
  get heldBytes(): number {
    return this.buf.byteLength + this.bytes + (this.mode.m === 'literal' ? this.mode.have : 0);
  }

  push(chunk: Uint8Array): ReaderEvent[] {
    if (this.mode.m === 'dead') return [];
    const joined = new Uint8Array(this.buf.byteLength + chunk.byteLength);
    joined.set(this.buf);
    joined.set(chunk, this.buf.byteLength);
    this.buf = joined;
    const events: ReaderEvent[] = [];
    while (this.step(events));
    return events;
  }

  private fatal(events: ReaderEvent[], text: string): false {
    events.push({ kind: 'reject', tag: null, code: 'BAD', text, fatal: true });
    this.mode = { m: 'dead' };
    this.buf = new Uint8Array(0);
    this.parts = [];
    this.bytes = 0;
    return false;
  }

  private reset(): void {
    this.parts = [];
    this.literals = 0;
    this.bytes = 0;
  }

  /** One unit of progress; false when it needs more bytes (or the connection is over). */
  private step(events: ReaderEvent[]): boolean {
    const mode = this.mode;
    if (mode.m === 'dead') return false;
    if (mode.m === 'literal') {
      const take = Math.min(mode.need - mode.have, this.buf.byteLength);
      if (take > 0) {
        mode.got.push(this.buf.slice(0, take));
        mode.have += take;
        this.buf = this.buf.slice(take);
      }
      if (mode.have < mode.need) return false;
      const data = new Uint8Array(mode.need);
      let at = 0;
      for (const g of mode.got) {
        data.set(g, at);
        at += g.byteLength;
      }
      this.bytes += mode.need;
      this.parts.push(data);
      this.mode = { m: 'line' };
      return true;
    }
    const b = this.buf;
    let nl = -1;
    for (let i = 0; i + 1 < b.byteLength; i++) {
      if (b[i] === 13 && b[i + 1] === 10) {
        nl = i;
        break;
      }
    }
    if (nl < 0) {
      // The line's CR may be the last byte held, its LF still to come.
      return b.byteLength > this.limits.maxLine + 1 ? this.fatal(events, 'line too long') : false;
    }
    if (nl > this.limits.maxLine) return this.fatal(events, 'line too long');
    const line = dec.decode(b.subarray(0, nl));
    this.buf = b.slice(nl + 2);
    this.bytes += nl + 2;
    if (this.bytes > this.limits.maxCommand) return this.fatal(events, 'command too large');
    const m = LITERAL_SUFFIX.exec(line);
    if (!m) {
      this.parts.push(line);
      const parts = this.parts;
      this.reset();
      try {
        events.push({ kind: 'command', command: parseCommand(parts) });
      } catch (e) {
        if (!(e instanceof ImapSyntaxError)) throw e;
        events.push({ kind: 'reject', tag: e.tag, code: 'BAD', text: e.message, fatal: false });
      }
      return true;
    }
    const text = line.slice(0, m.index);
    const need = Number(m[1]);
    const sync = m[2] === '';
    this.parts.push(text);
    const first = peek(this.parts[0] as string);
    if (++this.literals > this.limits.maxLiterals) return this.fatal(events, 'too many literals');
    const tooBig = need > this.limits.maxLiteral(first.name, this.literals - 1) || this.bytes + need > this.limits.maxCommand;
    if (tooBig) {
      // A client that waits for `+` sends no payload, so a refusal leaves the line clean. One that does
      // not wait has the bytes on the way already: nothing after them can be told from a command.
      if (!sync) return this.fatal(events, 'literal too large');
      events.push({ kind: 'reject', tag: first.tag, code: 'TOOBIG', text: 'literal too large', fatal: false });
      this.reset();
      return true;
    }
    if (sync) events.push({ kind: 'continue' });
    this.mode = { m: 'literal', need, got: [], have: 0 };
    return true;
  }
}

/** The tag and command name of a line that is not parsed yet, as far as its start shows them. */
function peek(start: string): { tag: string | null; name: string } {
  const m = /^(\S{1,64}) (\S+)(?: (\S+))?/.exec(start);
  if (!m) return { tag: null, name: '' };
  const name = m[2]!.toUpperCase();
  return { tag: m[1]!, name: name === 'UID' && m[3] ? m[3].toUpperCase() : name };
}
