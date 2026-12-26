import { describe, expect, it } from 'vitest';
import { ImapSyntaxError, MAX_DEPTH, parseCommand, type Part } from '../src/index.js';

const enc = new TextEncoder();
const parse = (...parts: Part[]) => parseCommand(parts);

describe('parseCommand', () => {
  it('reads a tag, a command and its arguments', () => {
    expect(parse('a1 login "user@example.test" "p\\"w\\\\d"')).toEqual({
      tag: 'a1',
      name: 'LOGIN',
      uid: false,
      args: [
        { t: 'string', v: 'user@example.test' },
        { t: 'string', v: 'p"w\\d' },
      ],
    });
  });

  it('puts a literal where it sat, between quoted strings and atoms', () => {
    const c = parse('a2 LOGIN ', enc.encode('us er'), ' ', enc.encode('pa\r\nss'), '');
    expect(c.args).toEqual([
      { t: 'literal', v: enc.encode('us er') },
      { t: 'literal', v: enc.encode('pa\r\nss') },
    ]);
    expect(parse('x APPEND INBOX (\\Seen) ', enc.encode('body'), '').args.map((a) => a.t)).toEqual(['atom', 'list', 'literal']);
  });

  it('takes UID as a prefix of the command that follows', () => {
    expect(parse('a UID fetch 1:* (FLAGS)')).toMatchObject({ name: 'FETCH', uid: true });
    expect(parse('a UID')).toMatchObject({ name: 'UID', uid: false, args: [] });
  });

  it('reads lists, NIL and nesting', () => {
    expect(parse('a STATUS INBOX (MESSAGES (a b) NIL)').args[1]).toEqual({
      t: 'list',
      v: [
        { t: 'atom', v: 'MESSAGES' },
        { t: 'list', v: [{ t: 'atom', v: 'a' }, { t: 'atom', v: 'b' }] },
        { t: 'nil' },
      ],
    });
  });

  it('keeps a BODY[...] section with its spaces, parentheses and partial as one atom', () => {
    const c = parse('a FETCH 1 (BODY.PEEK[HEADER.FIELDS (From "To")]<0.512> UID)');
    expect(c.args[1]).toEqual({
      t: 'list',
      v: [{ t: 'atom', v: 'BODY.PEEK[HEADER.FIELDS (From "To")]<0.512>' }, { t: 'atom', v: 'UID' }],
    });
  });

  it('allows an empty tag-only line, which is how DONE reaches the handler', () => {
    expect(parse('DONE')).toMatchObject({ tag: 'DONE', name: '' });
  });

  it.each([
    ['no tag', ' LOGIN a b'],
    ['a tag with +', 'a+ NOOP'],
    ['a control character', 'a NOOP\u0001'],
    ['a bare LF in a string', 'a LOGIN "a\nb" c'],
    ['an unterminated quote', 'a LOGIN "abc'],
    ['an unclosed list', 'a FETCH 1 (FLAGS'],
    ['a stray close', 'a NOOP )'],
    ['an unclosed section', 'a FETCH 1 (BODY[HEADER)'],
    ['a bad quoted escape', 'a LOGIN "a\\nb" c'],
    ['a tag over 64 characters', `${'t'.repeat(65)} NOOP`],
  ])('refuses %s', (_why, line) => {
    expect(() => parse(line)).toThrow(ImapSyntaxError);
  });

  it('carries the tag in the error when it got that far, so the answer can be tagged', () => {
    try {
      parse('a9 LOGIN "abc');
      expect.unreachable();
    } catch (e) {
      expect((e as ImapSyntaxError).tag).toBe('a9');
    }
  });

  it('refuses nesting deeper than MAX_DEPTH without recursing without bound', () => {
    const deep = (n: number) => `a X ${'('.repeat(n)}${')'.repeat(n)}`;
    expect(() => parse(deep(MAX_DEPTH))).not.toThrow();
    expect(() => parse(deep(MAX_DEPTH + 1))).toThrow(/too deep/);
    expect(() => parse(deep(50_000))).toThrow(/too deep/);
  });
});
