import { ImapSyntaxError } from './errors.js';
import { parseCommand, validTag, type ParsedCommand, type Part } from './tokens.js';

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

type Mode = { m: 'line' } | { m: 'literal'; need: number; data: Uint8Array; have: number } | { m: 'dead' };

/** A literal's buffer starts here and doubles as bytes arrive: an announcement reserves nothing. */
const LITERAL_START = 64 * 1024;

/**
 * Frames a client's bytes into commands, however they are split, and never holds more than its
 * limits allow: the bytes come from the open internet. Pure and synchronous, so it holds nothing
 * across a sleep that the caller does not keep: `pending` says when it holds a partial command.
 *
 * Cost grows with the input: bytes are read from a buffer by offset, the search for a line's end
 * resumes where the last one stopped, and the buffer is compacted only when it needs room, so no
 * byte is copied or scanned more than a few times however the client splits or pipelines them.
 * `work` counts the bytes scanned and copied, which is what a test holds to that.
 *
 * What is held is at most `maxLine` plus one chunk the host handed over: a chunk is joined before
 * its lines are judged.
 */
export class CommandReader {
  private buf = new Uint8Array(1024);
  /** Unread bytes are `buf[rd..wr)`. */
  private rd = 0;
  private wr = 0;
  /** Where the search for the next CRLF resumes. */
  private scan = 0;
  private parts: Part[] = [];
  private literals = 0;
  private bytes = 0;
  private mode: Mode = { m: 'line' };
  /** Bytes scanned or copied so far, counted where each is examined, for tests that hold cost to the input's size. */
  work = 0;

  constructor(private readonly limits: ReaderLimits) {}

  /** Whether bytes of a command are held: a partial line, or a literal in flight. */
  get pending(): boolean {
    return this.heldBytes > 0 || this.parts.length > 0 || this.mode.m === 'literal';
  }

  /** What the line buffer and the literal in flight have reserved, for tests that hold memory to what arrived. */
  get capacity(): number {
    return this.buf.byteLength + (this.mode.m === 'literal' ? this.mode.data.byteLength : 0);
  }

  /** The bytes held for a partial command. */
  get heldBytes(): number {
    return this.wr - this.rd + this.bytes + (this.mode.m === 'literal' ? this.mode.have : 0);
  }

  push(chunk: Uint8Array): ReaderEvent[] {
    if (this.mode.m === 'dead') return [];
    this.room(chunk.byteLength);
    this.buf.set(chunk, this.wr);
    this.wr += chunk.byteLength;
    this.work += chunk.byteLength;
    const events: ReaderEvent[] = [];
    while (this.step(events));
    if (this.rd === this.wr) this.rd = this.wr = this.scan = 0;
    return events;
  }

  /** Makes room for `n` more bytes: compacts when that frees at least half the buffer, otherwise grows it. */
  private room(n: number): void {
    if (this.wr + n <= this.buf.byteLength) return;
    const held = this.wr - this.rd;
    const next = this.rd >= this.buf.byteLength / 2 && held + n <= this.buf.byteLength ? this.buf : new Uint8Array(Math.max(this.buf.byteLength * 2, held + n));
    next.set(this.buf.subarray(this.rd, this.wr), 0);
    this.work += held;
    this.scan -= this.rd;
    this.wr = held;
    this.rd = 0;
    this.buf = next;
  }

  private fatal(events: ReaderEvent[], text: string): false {
    events.push({ kind: 'reject', tag: null, code: 'BAD', text, fatal: true });
    this.mode = { m: 'dead' };
    this.buf = new Uint8Array(0);
    this.rd = this.wr = this.scan = 0;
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
      const take = Math.min(mode.need - mode.have, this.wr - this.rd);
      if (take > 0) {
        if (mode.have + take > mode.data.byteLength) {
          const grown = new Uint8Array(Math.min(mode.need, Math.max(mode.data.byteLength * 2, mode.have + take)));
          grown.set(mode.data.subarray(0, mode.have));
          this.work += mode.have;
          mode.data = grown;
        }
        mode.data.set(this.buf.subarray(this.rd, this.rd + take), mode.have);
        mode.have += take;
        this.rd += take;
        this.scan = this.rd;
        this.work += take;
      }
      if (mode.have < mode.need) return false;
      this.bytes += mode.need;
      this.parts.push(mode.data);
      this.mode = { m: 'line' };
      return true;
    }
    const b = this.buf;
    let nl = -1;
    let i = Math.max(this.scan, this.rd);
    for (; i + 1 < this.wr; i++) {
      this.work++;
      if (b[i] === 13 && b[i + 1] === 10) {
        nl = i;
        break;
      }
    }
    if (nl < 0) {
      // The line's CR may be the last byte held, its LF still to come.
      this.scan = Math.max(this.rd, this.wr - 1);
      return this.wr - this.rd > this.limits.maxLine + 1 ? this.fatal(events, 'line too long') : false;
    }
    if (nl - this.rd > this.limits.maxLine) return this.fatal(events, 'line too long');
    const line = dec.decode(b.subarray(this.rd, nl));
    this.bytes += nl + 2 - this.rd;
    this.rd = this.scan = nl + 2;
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
    this.mode = { m: 'literal', need, data: new Uint8Array(Math.min(need, LITERAL_START)), have: 0 };
    return true;
  }
}

/** The tag and command name of a line that is not parsed yet, as far as its start shows them. */
function peek(start: string): { tag: string | null; name: string } {
  const m = /^(\S{1,64}) (\S+)(?: (\S+))?/.exec(start);
  if (!m) return { tag: null, name: '' };
  const name = m[2]!.toUpperCase();
  return { tag: validTag(m[1]!) ? m[1]! : null, name: name === 'UID' && m[3] ? m[3].toUpperCase() : name };
}
