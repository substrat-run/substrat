import { describe, expect, it, vi } from 'vitest';
import { bodyStructure, envelope, parseMessage, sectionOf, MAX_PARTS, MAX_ADDRESSES, MAX_BOUNDARY, MAX_HEADER_BLOCK, MAX_HEADERS, MAX_HEADER_VALUE, MAX_PARAMS, type MimePart, type ParseMeter } from '../src/index.js';

const enc = new TextEncoder();
const dec = new TextDecoder();
const crlf = (s: string) => enc.encode(s.replace(/\n/g, '\r\n'));

const simple = crlf(`From: Ann Lee <ann@example.test>
To: bob@example.test, "Doe, Jo" <jo@example.test>
Cc: (nobody) carl@example.test
Subject: Hello
 there
Date: Fri, 25 Dec 2026 10:00:00 +0000
Message-ID: <m1@example.test>
Content-Type: text/plain; charset="utf-8"

Hi Bob
second line
`);

const multi = crlf(`From: a@example.test
Subject: =?utf-8?q?Fr=C3=A5n?=
Content-Type: multipart/mixed; boundary="outer"

preamble
--outer
Content-Type: multipart/alternative; boundary=inner

--inner
Content-Type: text/plain

plain
--inner
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: quoted-printable

<p>html</p>
--inner--

--outer
Content-Type: application/pdf; name="a.pdf"
Content-Disposition: attachment; filename="a.pdf"
Content-Transfer-Encoding: base64

JVBERi0=
--outer
Content-Type: message/rfc822

Subject: inner message
From: x@example.test

inner body
--outer--
epilogue
`);

describe('parseMessage', () => {
  it('reads headers, unfolds them and finds the body', () => {
    const m = parseMessage(simple);
    expect(m.headers.find((h) => h.name.toLowerCase() === 'subject')?.value).toBe('Hello there');
    expect(dec.decode(sectionOf(simple, m, 'TEXT')!)).toBe('Hi Bob\r\nsecond line\r\n');
    expect(dec.decode(sectionOf(simple, m, 'HEADER')!).endsWith('\r\n\r\n')).toBe(true);
    expect(m.type).toBe('text');
    expect(m.size).toBe(21);
    expect(m.lines).toBe(2);
  });

  it('builds the envelope IMAP clients list a message by', () => {
    expect(envelope(parseMessage(simple))).toBe(
      '("Fri, 25 Dec 2026 10:00:00 +0000" "Hello there" (("Ann Lee" NIL "ann" "example.test")) (("Ann Lee" NIL "ann" "example.test")) (("Ann Lee" NIL "ann" "example.test")) ' +
        '((NIL NIL "bob" "example.test") ("Doe, Jo" NIL "jo" "example.test")) ((NIL NIL "carl" "example.test")) NIL NIL "<m1@example.test>")',
    );
  });

  it('puts a header that is not ASCII in a literal, as bytes, and leaves encoded words to the client', () => {
    expect(envelope(parseMessage(multi))).toContain('"=?utf-8?q?Fr=C3=A5n?="');
    const raw = crlf('Subject: ').slice(0, 9);
    const m = parseMessage(new Uint8Array([...raw, 0xe5, ...crlf('\n\nx')]));
    expect(envelope(m)).toContain('{1}\r\n\xe5');
  });

  it('walks multipart, nested multipart and an embedded message', () => {
    const m = parseMessage(multi);
    expect(m.children.map((c) => `${c.type}/${c.subtype}`)).toEqual(['multipart/alternative', 'application/pdf', 'message/rfc822']);
    expect(m.children[0]!.children.map((c) => c.subtype)).toEqual(['plain', 'html']);
    expect(dec.decode(sectionOf(multi, m, '1.1')!)).toBe('plain');
    expect(dec.decode(sectionOf(multi, m, '1.2')!)).toBe('<p>html</p>');
    expect(dec.decode(sectionOf(multi, m, '2')!)).toBe('JVBERi0=');
    expect(dec.decode(sectionOf(multi, m, '3.TEXT')!)).toBe('inner body');
    expect(dec.decode(sectionOf(multi, m, '3.HEADER')!)).toBe('Subject: inner message\r\nFrom: x@example.test\r\n\r\n');
    expect(dec.decode(sectionOf(multi, m, '1.2.MIME')!)).toBe('Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n');
    expect(sectionOf(multi, m, '9')).toBeNull();
    expect(sectionOf(multi, m, '2.1')).toBeNull();
  });

  it('answers HEADER.FIELDS and HEADER.FIELDS.NOT without regard to case, ending in a blank line', () => {
    const m = parseMessage(simple);
    expect(dec.decode(sectionOf(simple, m, 'HEADER.FIELDS', ['subject', 'FROM'])!)).toBe('From: Ann Lee <ann@example.test>\r\nSubject: Hello\r\n there\r\n\r\n');
    const not = dec.decode(sectionOf(simple, m, 'HEADER.FIELDS.NOT', ['from', 'to', 'cc', 'subject', 'date', 'content-type'])!);
    expect(not).toBe('Message-ID: <m1@example.test>\r\n\r\n');
  });

  it('writes the bodystructure, with and without extension data', () => {
    const m = parseMessage(multi);
    const x = '((NIL NIL "x" "example.test"))';
    expect(bodyStructure(m, false)).toBe(
      '((("TEXT" "PLAIN" NIL NIL NIL "7BIT" 5 0)("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "QUOTED-PRINTABLE" 11 0) "ALTERNATIVE")' +
        '("APPLICATION" "PDF" ("NAME" "a.pdf") NIL NIL "BASE64" 8)' +
        `("MESSAGE" "RFC822" NIL NIL NIL "7BIT" 58 (NIL "inner message" ${x} ${x} ${x} NIL NIL NIL NIL NIL) ("TEXT" "PLAIN" NIL NIL NIL "7BIT" 10 0) 3) "MIXED")`,
    );
    expect(bodyStructure(m, true)).toContain('("ATTACHMENT" ("FILENAME" "a.pdf"))');
    expect(bodyStructure(parseMessage(simple), true)).toBe('("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 21 2 NIL NIL NIL NIL)');
  });

  it('takes a message without a body, bare line feeds and a missing boundary without throwing', () => {
    expect(() => parseMessage(enc.encode('Subject: x'))).not.toThrow();
    expect(parseMessage(enc.encode('Subject: x\n\nbody\n')).size).toBe(5);
    const noBoundary = parseMessage(crlf('Content-Type: multipart/mixed\n\nxx\n'));
    expect(noBoundary.children).toEqual([]);
  });

  it('bounds the parts and the depth it will build, whatever the message says', () => {
    const many = crlf(`Content-Type: multipart/mixed; boundary=b\n\n` + '--b\n\nx\n'.repeat(MAX_PARTS + 50) + '--b--\n');
    expect(parseMessage(many).children.length).toBeLessThanOrEqual(MAX_PARTS);
    let deep = 'x\n';
    for (let i = 0; i < 40; i++) deep = `Content-Type: multipart/mixed; boundary=b${i}\n\n--b${i}\n${deep}--b${i}--\n`;
    const walk = (p: { children: unknown[] }, d = 0): number => (p.children.length ? walk(p.children[0] as { children: unknown[] }, d + 1) : d);
    expect(walk(parseMessage(crlf(deep)))).toBeLessThanOrEqual(20);
  });

  it('has no more parts than MAX_PARTS, an embedded message included', () => {
    const kids = '--b\n\nx\n'.repeat(MAX_PARTS - 2) + '--b\nContent-Type: message/rfc822\n\nSubject: in\n\nbody\n';
    const m = parseMessage(crlf(`Content-Type: multipart/mixed; boundary=b\n\n${kids}--b--\n`));
    const count = (p: MimePart): number => 1 + p.children.reduce((n, c) => n + count(c), 0);
    expect(count(m)).toBeLessThanOrEqual(MAX_PARTS);
  });

  it('puts no NUL inside a literal, and keeps a sender-chosen parameter name from being a property', () => {
    const m = parseMessage(new Uint8Array([...crlf('Subject: a'), 0, 0xe5, ...crlf('b\nContent-Type: text/plain; __proto__=x; charset=y\n\nz')]));
    expect(envelope(m)).toContain('{4}\r\na \xe5b');
    expect(m.params.charset).toBe('y');
    expect(Object.getPrototypeOf(m.params)).toBeNull();
    expect(Object.keys(m.params)).toEqual(['__proto__', 'charset']);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe('parseMessage costs what the message weighs, not its parts times its size', () => {
  const meter = (raw: Uint8Array): ParseMeter => {
    const m: ParseMeter = { parts: 0, scanned: 0, delimiters: 0 };
    parseMessage(raw, m);
    return m;
  };

  it('scans a message of many parts with no blank line a few times, not once per part', () => {
    const raw = crlf('Content-Type: multipart/mixed; boundary=b\n\n' + ('--b\nX-Filler: ' + 'y'.repeat(2000) + '\n').repeat(1500) + '--b--\n');
    expect(meter(raw).scanned).toBeLessThanOrEqual(4 * raw.byteLength);
  });

  it('scans a message of delimiter lines alone a few times too', () => {
    const raw = crlf('Content-Type: multipart/mixed; boundary=b\n\n' + '--b\n'.repeat(200000));
    expect(meter(raw).scanned).toBeLessThanOrEqual(4 * raw.byteLength);
  });

  it('stops collecting delimiters once there are more than the parts it will build', () => {
    const raw = crlf('Content-Type: multipart/mixed; boundary=b\n\n' + '--b\n'.repeat(200000));
    expect(meter(raw).delimiters).toBeLessThanOrEqual(MAX_PARTS + 1);
  });

  it('builds a bounded number of headers, header text and addresses from one huge message', () => {
    const many = parseMessage(crlf('X-A: 1\n'.repeat(100000) + '\nbody'));
    expect(many.headers.length).toBeLessThanOrEqual(MAX_HEADERS);
    const to = parseMessage(crlf('To: ' + 'a@b, '.repeat(800000) + '\n\nbody'));
    expect(to.headers[0]!.value.length).toBeLessThanOrEqual(MAX_HEADER_VALUE);
    expect((envelope(to).match(/\(NIL NIL "a" "b"\)/g) ?? []).length).toBeLessThanOrEqual(MAX_ADDRESSES);
    const params = parseMessage(crlf('Content-Type: text/plain' + '; p=1'.repeat(100000) + '\n\nbody'));
    expect(Object.keys(params.params).length).toBeLessThanOrEqual(MAX_PARAMS);
  });

  it('still answers HEADER from the bytes when the header block is larger than it parses', () => {
    const raw = crlf('To: ' + 'a@b, '.repeat(200000) + '\nSubject: late\n\nbody');
    const m = parseMessage(raw);
    expect(sectionOf(raw, m, 'HEADER')!.byteLength).toBe(raw.byteLength - 4);
    expect(sectionOf(raw, m, 'TEXT')!.byteLength).toBe(4);
  });
});

describe('parseMessage on hostile multiparts', () => {
  const meter = (raw: Uint8Array): ParseMeter => {
    const m: ParseMeter = { parts: 0, scanned: 0, delimiters: 0 };
    parseMessage(raw, m);
    return m;
  };

  it('takes a 60 KB boundary that nearly matches on every line for no more than the message weighs, and builds no parts from it', () => {
    const boundary = 'a'.repeat(60000);
    const raw = crlf(`Content-Type: multipart/mixed; boundary="${boundary}"\n\n` + `--${boundary.slice(1)}x\n`.repeat(100));
    const m: ParseMeter = { parts: 0, scanned: 0, delimiters: 0 };
    expect(parseMessage(raw, m).children).toEqual([]);
    expect(m.scanned).toBeLessThanOrEqual(4 * raw.byteLength);
  });

  it('uses a boundary of 70 characters and no longer one, even when the message delimits with it', () => {
    const parts = (len: number) => {
      const b = 'a'.repeat(len);
      return parseMessage(crlf(`Content-Type: multipart/mixed; boundary="${b}"\n\n--${b}\n\nx\n--${b}--\n`)).children.length;
    };
    expect(parts(MAX_BOUNDARY)).toBe(1);
    expect(parts(MAX_BOUNDARY + 1)).toBe(0);
  });

  it('takes a 70-character boundary that nearly matches on 60,000 lines for a few passes over the message', () => {
    const boundary = 'a'.repeat(MAX_BOUNDARY);
    const raw = crlf(`Content-Type: multipart/mixed; boundary="${boundary}"\n\n` + `--${boundary.slice(1)}x\n`.repeat(60000));
    const m = meter(raw);
    expect(m.scanned).toBeLessThanOrEqual(4 * raw.byteLength);
    expect(m.delimiters).toBe(0);
  });

  it('collects no more delimiters than MAX_PARTS + 1, and builds no more parts', () => {
    const raw = crlf('Content-Type: multipart/mixed; boundary=b\n\n' + '--b\n'.repeat(200000));
    const m: ParseMeter = { parts: 0, scanned: 0, delimiters: 0 };
    parseMessage(raw, m);
    expect(m.delimiters).toBe(MAX_PARTS + 1);
    expect(m.parts).toBeLessThanOrEqual(MAX_PARTS);
  });

  it('parses a header block up to MAX_HEADER_BLOCK and no further, and parameters up to MAX_PARAMS', () => {
    const raw = crlf('To: ' + 'a@b, '.repeat((MAX_HEADER_BLOCK / 5) * 2) + '\nSubject: late\n\nbody');
    expect(parseMessage(raw).headers.map((h) => h.name)).toEqual(['To']);
    const names = Array.from({ length: 5000 }, (_, i) => `p${i}=1`).join('; ');
    const m = parseMessage(crlf(`Content-Type: text/plain; ${names}\n\nbody`));
    expect(Object.keys(m.params)).toHaveLength(MAX_PARAMS);
  });

  it('looks at no more of a big message than its size: every search, comparison and slice of it is counted', () => {
    // A thousand parts, none with a blank line: where a scan to the end of the message per part shows.
    const raw = crlf('Content-Type: multipart/mixed; boundary=b\n\n' + ('--b\nX-Filler: ' + 'y'.repeat(3000) + '\n').repeat(1000) + '--b--\n');
    const big = 1 << 20;
    let cost = 0;
    const io = String.prototype.indexOf;
    const ex = RegExp.prototype.exec;
    const sl = String.prototype.slice;
    const sw = String.prototype.startsWith;
    const spies = [
      vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, search: string, from?: number) {
        const i = io.call(this, search, from);
        if (this.length >= big) cost += (i < 0 ? this.length : i) - (from ?? 0) + 1;
        return i;
      }),
      vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, str: string) {
        if (str.length >= big) cost += str.length - (this.global || this.sticky ? this.lastIndex : 0);
        return ex.call(this, str);
      }),
      vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, a?: number, b?: number) {
        const out = sl.call(this, a, b);
        if (this.length >= big) cost += out.length;
        return out;
      }),
      vi.spyOn(String.prototype, 'startsWith').mockImplementation(function (this: string, search: string, pos?: number) {
        if (this.length >= big) cost += search.length;
        return sw.call(this, search, pos);
      }),
    ];
    try {
      parseMessage(raw);
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(raw.byteLength).toBeGreaterThan(big);
    expect(cost).toBeLessThanOrEqual(4 * raw.byteLength);
  });
});
