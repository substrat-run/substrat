import { describe, expect, it } from 'vitest';
import { ImapSyntaxError, parseFetchItems, type Token } from '../src/index.js';

const atom = (v: string): Token => ({ t: 'atom', v });

describe('parseFetchItems', () => {
  it('reads a header field list, quoted or not, and labels the answer as it was asked', () => {
    const [i] = parseFetchItems(atom('BODY.PEEK[HEADER.FIELDS (From "To" x-y)]<0.10>'));
    expect(i).toMatchObject({ kind: 'section', section: 'HEADER.FIELDS', fields: ['From', 'To', 'x-y'], marksSeen: false, partial: { start: 0, length: 10 }, label: 'BODY[HEADER.FIELDS (From To x-y)]<0>' });
  });

  it.each(['BODY[HEADER.FIELDS]', 'BODY[HEADER (a)]', 'BODY[HEADER.FIELDS (a (b))]', 'BODY[1.x]', 'BODY[', 'BODY[]]'])('refuses %s', (a) => {
    expect(() => parseFetchItems(atom(a))).toThrow(ImapSyntaxError);
  });

  it('reads a section padded with a very long run of spaces without backtracking over it', () => {
    // A pattern with a lazy prefix and optional white space before a parenthesis is quadratic here.
    const pad = ' '.repeat(60000);
    expect(() => parseFetchItems(atom(`BODY[HEADER.FIELDS${pad}x]`))).toThrow(ImapSyntaxError);
    expect(parseFetchItems(atom(`BODY[${pad}]`))).toHaveLength(1);
  });
});
