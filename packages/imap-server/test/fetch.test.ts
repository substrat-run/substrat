import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImapHandler, MemoryStore, type MailStore } from '../src/index.js';
import { raw, serve, type TestHost } from './harness.js';

const enc = new TextEncoder();
const crlf = (s: string) => enc.encode(s.replace(/\n/g, '\r\n'));
const plain = crlf('From: Ann <ann@example.test>\nTo: bob@example.test\nSubject: One\nDate: Fri, 25 Dec 2026 10:00:00 +0000\nMessage-ID: <1@x>\n\nHello Bob\n');
const multi = crlf(
  'From: Carl <carl@example.test>\nSubject: Two\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain\n\nbody text\n--b\nContent-Type: application/pdf; name="a.pdf"\nContent-Disposition: attachment; filename="a.pdf"\nContent-Transfer-Encoding: base64\n\nJVBERi0=\n--b--\n',
);
const eight = new Uint8Array([...crlf('Subject: bytes\n\n'), 0xe5, 0x00, 0xff, 0x0d, 0x0a]);

const mail = new MemoryStore([{ name: 'INBOX' }, { name: 'Big' }]);
mail.deliver('INBOX', plain, { flags: ['\\Seen'] });
mail.deliver('INBOX', multi, { internalDate: '2026-12-24T08:30:00.000Z' });
mail.deliver('INBOX', eight);
for (let i = 0; i < 250; i++) mail.deliver('Big', crlf(`Subject: m${i}\n\nx\n`));

/** The store, counting how a FETCH reads it. */
const reads: { limit: number }[] = [];
const counting: MailStore = {
  folders: () => mail.folders(),
  folder: (n) => mail.folder(n),
  messages: (f, r, limit) => (reads.push({ limit }), mail.messages(f, r, limit)),
  raw: (f, u) => mail.raw(f, u),
};

let host: TestHost;
beforeAll(async () => {
  host = await serve(() => new ImapHandler({ auth: { login: async () => ({ ok: true, account: 'ann' }) }, store: () => counting }), { sleep: true });
});
afterAll(() => host.stop());

const client = () => new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user: 'u', pass: 'p' }, logger: false, disableCompression: true });

describe('FETCH with a real client', () => {
  it('lists messages by envelope, flags, size and date', async () => {
    const c = client();
    await c.connect();
    await c.mailboxOpen('INBOX');
    const all: { uid: number; seq: number; flags?: Set<string>; size?: number; envelope?: { subject?: string; from?: { address?: string }[] }; internalDate?: Date | string }[] = [];
    for await (const m of c.fetch('1:*', { uid: true, flags: true, size: true, envelope: true, internalDate: true })) all.push(m);
    expect(all.map((m) => m.uid)).toEqual([1, 2, 3]);
    expect(all[0]).toMatchObject({ seq: 1, size: plain.byteLength, envelope: { subject: 'One', from: [{ address: 'ann@example.test' }] } });
    expect([...all[0]!.flags!]).toEqual(['\\Seen']);
    expect(new Date(all[1]!.internalDate as Date).toISOString()).toBe('2026-12-24T08:30:00.000Z');
    expect(all[2]!.envelope?.subject).toBe('bytes');
    await c.logout();
  });

  it('gives the body structure, a part of it, the headers, and a message exactly as stored', async () => {
    const c = client();
    await c.connect();
    await c.mailboxOpen('INBOX');
    const m = await c.fetchOne('2', { bodyStructure: true });
    if (!m) throw new Error('no message');
    expect(m.bodyStructure).toMatchObject({ type: 'multipart/mixed', childNodes: [{ part: '1', type: 'text/plain' }, { part: '2', type: 'application/pdf', disposition: 'attachment' }] });
    const part = await c.download('2', '2', { uid: false });
    const chunks: Buffer[] = [];
    for await (const ch of part.content) chunks.push(ch as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('%PDF-');
    const h = await c.fetchOne('1', { headers: ['subject'] });
    expect(h && h.headers?.toString()).toBe('Subject: One\r\n\r\n');
    const src = await c.fetchOne('3', { source: true });
    expect(src && Buffer.from(src.source!).equals(Buffer.from(eight))).toBe(true);
    await c.logout();
  });

  it('is answered in pages and the host was rebuilt as often as it slept', async () => {
    const c = client();
    await c.connect();
    await c.mailboxOpen('Big');
    reads.length = 0;
    let n = 0;
    for await (const _ of c.fetch('1:*', { uid: true, flags: true })) n++;
    expect(n).toBe(250);
    expect(reads.map((r) => r.limit)).toEqual([100, 100, 100]);
    expect(host.made()).toBeGreaterThan(3);
    await c.logout();
  });
});

describe('FETCH on the wire', () => {
  async function session() {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN u p\r\n');
    await s.until(/1 OK/);
    return s;
  }

  it('answers a partial fetch with its origin, and an item that is not there with NIL', async () => {
    const s = await session();
    s.send('2 SELECT INBOX\r\n3 UID FETCH 1 (BODY.PEEK[TEXT]<2.5> BODY.PEEK[7])\r\n');
    const t = await s.until(/3 OK/);
    expect(t).toContain('* 1 FETCH (UID 1 BODY[TEXT]<2> {5}\r\nllo B');
    expect(t).toContain(' BODY[7] NIL)\r\n3 OK UID FETCH completed');
    s.destroy();
  });

  it('adds UID to a UID FETCH, answers a range with nothing in it, and refuses what it cannot read', async () => {
    const s = await session();
    s.send('2 UID FETCH 1 FLAGS\r\n3 SELECT INBOX\r\n4 UID FETCH 2 FLAGS\r\n5 UID FETCH 50:90 FLAGS\r\n6 FETCH 1 (NOSUCH)\r\n7 FETCH 0 FLAGS\r\n8 FETCH 1 (BODY[HEADER.FIELDS])\r\n9 FETCH 1 BODY[9.HEADER.FIELDS.NOT (a)]\r\n10 FETCH 1:* ALL\r\n');
    const t = await s.until(/10 OK/);
    expect(t).toContain('2 BAD no mailbox selected');
    expect(t).toContain('* 2 FETCH (UID 2 FLAGS ())\r\n4 OK');
    expect(t).toMatch(/\r\n5 OK UID FETCH completed/);
    expect(t).not.toMatch(/\* \d+ FETCH \(UID 5\d/);
    expect(t).toContain('6 BAD unknown fetch item');
    expect(t).toContain('7 BAD invalid sequence set');
    expect(t).toContain('8 BAD bad section');
    expect(t).toContain('9 OK');
    expect(t).toContain('* 1 FETCH (FLAGS (\\Seen) INTERNALDATE "25-Dec-2026 10:00:00 +0000" RFC822.SIZE');
    s.destroy();
  });

  it('refuses more items than a client can mean', async () => {
    const s = await session();
    s.send(`2 SELECT INBOX\r\n3 FETCH 1 (${'FLAGS '.repeat(40)})\r\n`);
    expect(await s.until(/3 BAD/)).toContain('3 BAD wrong number of fetch items');
    s.destroy();
  });

  it('echoes nothing a client sent that could start a line of response', async () => {
    const s = await session();
    s.send('2 SELECT INBOX\r\n3 FETCH 1 BODY[HEADER.FIELDS ("x\n9 OK hacked")]\r\n4 NOOP\r\n');
    const t = await s.until(/4 OK/);
    expect(t).toContain('3 BAD control character');
    expect(t).not.toMatch(/^9 OK hacked/m);
    expect(t).not.toContain('hacked');
    s.destroy();
  });
});
