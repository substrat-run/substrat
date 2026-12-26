import { describe, expect, it } from 'vitest';
import { ImapSyntaxError, MAX_FETCH_ITEMS, MAX_HEADER_FIELDS, parseCommand, parseFetchItems, type Token } from '../src/index.js';

const atom = (v: string): Token => ({ t: 'atom', v });

describe('parseFetchItems', () => {
  it('reads a header field list, quoted or not, and labels the answer as it was asked', () => {
    const [i] = parseFetchItems(atom('BODY.PEEK[HEADER.FIELDS (From "To" x-y)]<0.10>'));
    expect(i).toMatchObject({ kind: 'section', section: 'HEADER.FIELDS', fields: ['From', 'To', 'x-y'], marksSeen: false, partial: { start: 0, length: 10 }, label: 'BODY[HEADER.FIELDS (From To x-y)]<0>' });
  });

  it.each(['BODY[HEADER.FIELDS]', 'BODY[HEADER (a)]', 'BODY[HEADER.FIELDS (a (b))]', 'BODY[1.x]', 'BODY[', 'BODY[]]'])('refuses %s', (a) => {
    expect(() => parseFetchItems(atom(a))).toThrow(ImapSyntaxError);
  });

  it.each(['BODY[0]', 'BODY[1.0.TEXT]', 'BODY[01]', 'BODY[1HEADER]', 'BODY[.HEADER]', 'BODY[.1]', 'BODY[MIME]', 'BODY[1..2]'])('refuses the section of %s, which RFC 3501 does not allow', (a) => {
    expect(() => parseFetchItems(atom(a))).toThrow(ImapSyntaxError);
  });

  it.each(['BODY[]', 'BODY[1]', 'BODY[1.2.3]', 'BODY[TEXT]', 'BODY[HEADER]', 'BODY[2.HEADER]', 'BODY[1.2.MIME]', 'BODY[3.TEXT]'])('takes the section of %s', (a) => {
    expect(parseFetchItems(atom(a))).toHaveLength(1);
  });

  it('takes a parenthesis inside a quoted field name and refuses one outside', () => {
    expect(parseFetchItems(atom('BODY[HEADER.FIELDS ("X(A" "B)")]'))[0]).toMatchObject({ fields: ['X(A', 'B)'] });
    for (const bad of ['BODY[HEADER.FIELDS (a (b))]', 'BODY[HEADER.FIELDS (a) b)]', 'BODY[HEADER.FIELDS (a(b)]']) expect(() => parseFetchItems(atom(bad))).toThrow(ImapSyntaxError);
  });

  it('reads a section padded with a very long run of spaces without backtracking over it', () => {
    // A pattern with a lazy prefix and optional white space before a parenthesis is quadratic here.
    const pad = ' '.repeat(60000);
    expect(() => parseFetchItems(atom(`BODY[HEADER.FIELDS${pad}x]`))).toThrow(ImapSyntaxError);
    expect(parseFetchItems(atom(`BODY[${pad}]`))).toHaveLength(1);
  });

  it('takes MAX_HEADER_FIELDS names and refuses one more', () => {
    const list = (n: number) => atom(`BODY[HEADER.FIELDS (${Array.from({ length: n }, (_, i) => `h${i}`).join(' ')})]`);
    expect(parseFetchItems(list(MAX_HEADER_FIELDS))).toHaveLength(1);
    expect(() => parseFetchItems(list(MAX_HEADER_FIELDS + 1))).toThrow(/too many header fields/);
  });

  it('takes MAX_FETCH_ITEMS items and refuses one more', () => {
    const items = (n: number): Token => ({ t: 'list', v: Array.from({ length: n }, () => atom('FLAGS')) });
    expect(parseFetchItems(items(MAX_FETCH_ITEMS))).toHaveLength(MAX_FETCH_ITEMS);
    expect(() => parseFetchItems(items(MAX_FETCH_ITEMS + 1))).toThrow(/number of fetch items/);
  });

  it.each([
    ['a bare LF in a quoted name', 'a FETCH 1 BODY[HEADER.FIELDS ("x\ny")]'],
    ['a bare CR in a quoted name', 'a FETCH 1 BODY[HEADER.FIELDS ("x\ry")]'],
    ['an escaped LF in a quoted name', 'a FETCH 1 BODY[HEADER.FIELDS ("x\\\ny")]'],
    ['a control character in an unquoted name', 'a FETCH 1 BODY[HEADER.FIELDS (x\u0001y)]'],
  ])('lets no control character through to the label: %s', (_why, line) => {
    expect(() => parseFetchItems(parseCommand([line]).args[1])).toThrow(ImapSyntaxError);
  });

  it('refuses a name that is not printable ASCII even when it did not come through the parser', () => {
    for (const bad of ['x\ny', 'x\ry', 'x\u0000y', 'x\u00e5y', 'x\u2028y']) {
      expect(() => parseFetchItems(atom(`BODY[HEADER.FIELDS ("${bad}")]`))).toThrow(ImapSyntaxError);
    }
  });
});
