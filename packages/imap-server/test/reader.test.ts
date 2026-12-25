import { describe, expect, it } from 'vitest';
import { CommandReader, type ReaderEvent, type ReaderLimits } from '../src/index.js';

const enc = new TextEncoder();
const limits = (over: Partial<ReaderLimits> = {}): ReaderLimits => ({
  maxLine: 64,
  maxLiteral: () => 16,
  maxCommand: 128,
  maxLiterals: 3,
  ...over,
});
const feed = (r: CommandReader, ...chunks: string[]): ReaderEvent[] => chunks.flatMap((c) => r.push(enc.encode(c)));
const names = (evs: ReaderEvent[]) => evs.map((e) => (e.kind === 'command' ? `cmd:${e.command.name}` : e.kind));

describe('CommandReader framing', () => {
  it('splits commands anywhere, a byte at a time', () => {
    const r = new CommandReader(limits());
    const evs = [...'a NOOP\r\nb NOOP\r\n'].flatMap((ch) => feed(r, ch));
    expect(names(evs)).toEqual(['cmd:NOOP', 'cmd:NOOP']);
    expect(r.pending).toBe(false);
  });

  it('holds a partial line, and says so', () => {
    const r = new CommandReader(limits());
    expect(feed(r, 'a NOO')).toEqual([]);
    expect(r.pending).toBe(true);
    expect(names(feed(r, 'P\r\n'))).toEqual(['cmd:NOOP']);
  });

  it('asks for a continuation for a synchronising literal and reads exactly its bytes', () => {
    const r = new CommandReader(limits());
    expect(names(feed(r, 'a LOGIN {3}\r\n'))).toEqual(['continue']);
    const evs = feed(r, 'bob {3}\r\n', 'pwd\r\n');
    expect(names(evs)).toEqual(['continue', 'cmd:LOGIN']);
    const cmd = evs.find((e) => e.kind === 'command');
    expect(cmd?.kind === 'command' && cmd.command.args).toEqual([
      { t: 'literal', v: enc.encode('bob') },
      { t: 'literal', v: enc.encode('pwd') },
    ]);
  });

  it('takes a non-synchronising literal without a continuation, and bytes that look like a command stay data', () => {
    const r = new CommandReader(limits());
    const evs = feed(r, 'a APPEND INBOX {8+}\r\nb NOOP\r\n\r\n');
    expect(names(evs)).toEqual(['cmd:APPEND']);
    expect(r.pending).toBe(false);
  });

  it('refuses a synchronising literal over the limit with a tagged answer, and goes on', () => {
    const r = new CommandReader(limits({ maxLiteral: () => 4 }));
    const evs = feed(r, 'a1 APPEND INBOX {5}\r\n', 'b NOOP\r\n');
    expect(evs[0]).toMatchObject({ kind: 'reject', tag: 'a1', code: 'TOOBIG', fatal: false });
    expect(names(evs)).toEqual(['reject', 'cmd:NOOP']);
  });

  it('closes on a non-synchronising literal over the limit, since its bytes are already on the way', () => {
    const r = new CommandReader(limits({ maxLiteral: () => 4 }));
    expect(feed(r, 'a APPEND INBOX {5+}\r\n')[0]).toMatchObject({ kind: 'reject', fatal: true });
    expect(feed(r, 'a NOOP\r\n')).toEqual([]);
  });

  it('closes on a line over the limit, whether or not it ever ends', () => {
    const r = new CommandReader(limits());
    expect(feed(r, 'a ' + 'x'.repeat(70))[0]).toMatchObject({ kind: 'reject', fatal: true });
    const r2 = new CommandReader(limits());
    expect(feed(r2, 'a ' + 'x'.repeat(70) + '\r\n')[0]).toMatchObject({ kind: 'reject', fatal: true });
  });

  it('counts the literals a command may carry and the bytes of the whole command', () => {
    const r = new CommandReader(limits({ maxLiterals: 2 }));
    const evs = feed(r, 'a X {1+}\r\nA {1+}\r\nB {1+}\r\nC\r\n');
    expect(evs.at(-1)).toMatchObject({ kind: 'reject', fatal: true });
    const r2 = new CommandReader(limits({ maxCommand: 20, maxLiteral: () => 16, maxLine: 64 }));
    expect(feed(r2, 'a X {16+}\r\n', '0123456789abcdef', ' {16+}\r\n')[0]).toMatchObject({ kind: 'reject', fatal: true });
  });

  it('asks the literal limit by command name and index, so a message may be large and a name may not', () => {
    const seen: [string, number][] = [];
    const r = new CommandReader(limits({ maxLiteral: (name, i) => (seen.push([name, i]), 16) }));
    feed(r, 'a append INBOX {1+}\r\nx {1+}\r\ny\r\n');
    expect(seen).toEqual([['APPEND', 0], ['APPEND', 1]]);
  });

  it('answers a syntax error with its tag and keeps reading', () => {
    const r = new CommandReader(limits());
    const evs = feed(r, 'a LOGIN "abc\r\nb NOOP\r\n');
    expect(evs[0]).toMatchObject({ kind: 'reject', tag: 'a', code: 'BAD', fatal: false });
    expect(names(evs)).toEqual(['reject', 'cmd:NOOP']);
  });

  it('never keeps more than the limits allow, whatever arrives', () => {
    const r = new CommandReader(limits({ maxLine: 1024, maxCommand: 4096 }));
    const chunk = 'x'.repeat(997);
    let fatal = false;
    for (let i = 0; i < 50 && !fatal; i++) fatal = feed(r, chunk).some((e) => e.kind === 'reject' && e.fatal);
    expect(fatal).toBe(true);
    expect(r.heldBytes).toBeLessThanOrEqual(1024 + 997);
  });
});
