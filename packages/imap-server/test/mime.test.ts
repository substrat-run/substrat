import { describe, expect, it } from 'vitest';
import { bodyStructure, envelope, parseMessage, sectionOf, MAX_PARTS } from '../src/index.js';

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
});
