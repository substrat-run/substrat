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

  it('refuses a command whose lines alone pass maxCommand, though each line is within maxLine', () => {
    const r = new CommandReader(limits({ maxLine: 64, maxCommand: 20 }));
    expect(feed(r, 'a ' + 'x'.repeat(30) + '\r\n')[0]).toMatchObject({ kind: 'reject', fatal: true, text: 'command too large' });
  });

  it('refuses a literal whose announcement alone passes maxCommand, before reading any of it', () => {
    const r = new CommandReader(limits({ maxLine: 64, maxLiteral: () => 100, maxCommand: 50 }));
    const evs = feed(r, 'a1 X {60}\r\n');
    expect(evs).toEqual([{ kind: 'reject', tag: 'a1', code: 'TOOBIG', text: 'literal too large', fatal: false }]);
    expect(r.heldBytes).toBe(0);
  });

  it('answers a TOOBIG with a tag only if the tag is one the parser would take', () => {
    const r = new CommandReader(limits({ maxLiteral: () => 1 }));
    expect(feed(r, '+\u001b[0m X {5}\r\n')[0]).toMatchObject({ kind: 'reject', tag: null });
  });
});

describe('CommandReader cost grows with the input, not its square', () => {
  const big = limits({ maxLine: 64 * 1024, maxCommand: 1 << 20, maxLiteral: () => 1 << 20 });

  it('reads a megabyte of pipelined commands in a few passes over the bytes', () => {
    const r = new CommandReader(big);
    const input = enc.encode('a NOOP\r\n'.repeat(131072));
    const evs = r.push(input);
    expect(evs).toHaveLength(131072);
    expect(r.work).toBeLessThanOrEqual(4 * input.byteLength);
  });

  it('reads the same bytes in 64 KiB chunks in a few passes too', () => {
    const r = new CommandReader(big);
    const input = enc.encode('a NOOP\r\n'.repeat(131072));
    let n = 0;
    for (let i = 0; i < input.byteLength; i += 65536) n += r.push(input.subarray(i, i + 65536)).length;
    expect(n).toBe(131072);
    expect(r.work).toBeLessThanOrEqual(4 * input.byteLength);
  });

  it('reads a 64 KiB line sent a byte at a time without rescanning it each time', () => {
    const r = new CommandReader(big);
    const line = enc.encode('a ' + 'x'.repeat(65000) + '\r\n');
    for (const b of line) r.push(new Uint8Array([b]));
    expect(r.work).toBeLessThanOrEqual(4 * line.byteLength);
  });

  it('holds a literal once, not twice, as it arrives', () => {
    const r = new CommandReader(big);
    r.push(enc.encode('a X {500000+}\r\n'));
    for (let i = 0; i < 5; i++) r.push(new Uint8Array(100000));
    expect(r.heldBytes).toBeLessThanOrEqual(500000 + 64);
    expect(r.work).toBeLessThanOrEqual(4 * 500100);
  });

  it('keeps its buffers to what arrived, however much is pipelined through them', () => {
    const r = new CommandReader(big);
    const chunk = enc.encode('a NOOP\r\n'.repeat(256) + 'b NO'); // ends inside a command
    const next = enc.encode('OP\r\n' + 'a NOOP\r\n'.repeat(255) + 'b NO');
    let peak = 0;
    for (let i = 0; i < 128; i++) {
      r.push(i === 0 ? chunk : next);
      peak = Math.max(peak, r.capacity);
    }
    // 128 chunks went through; the buffer never needed to hold more than a chunk and a line.
    expect(peak).toBeLessThanOrEqual(4 * (chunk.byteLength + 64));
  });

  it('reserves nothing for a literal when it is announced, and grows with what arrives', () => {
    const r = new CommandReader({ ...big, maxLiteral: () => 25 << 20, maxCommand: 26 << 20 });
    r.push(enc.encode('a APPEND INBOX {26214400+}\r\n'));
    expect(r.capacity).toBeLessThanOrEqual(64 * 1024 + 2048);
    r.push(new Uint8Array(200000));
    expect(r.capacity).toBeLessThanOrEqual(2 * 200000 + 64 * 1024 + 2048);
    expect(r.heldBytes).toBeGreaterThanOrEqual(200000);
  });

  it('copies a growing literal in doubling steps, so the bytes copied stay a small multiple of its size', () => {
    const size = 8 << 20;
    const r = new CommandReader({ ...big, maxLiteral: () => size, maxCommand: size + 1024 });
    r.push(enc.encode(`a APPEND INBOX {${size}+}\r\n`));
    const before = r.work;
    const chunk = new Uint8Array(1024);
    for (let sent = 0; sent < size; sent += chunk.byteLength) r.push(chunk);
    // Growing by exactly what arrived would copy about size^2 / 2k bytes (32 GB here); doubling copies under 2x size.
    expect(r.work - before).toBeLessThanOrEqual(4 * size);
  });
});
