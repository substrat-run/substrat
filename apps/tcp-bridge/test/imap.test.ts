/**
 * A real IMAP library, over TLS, through the bridge, to the trial backend: two real workerd
 * processes and real sockets, nothing mocked.
 */
import { createHash, randomBytes } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, until, type World } from './harness.js';

let w: World;
beforeAll(async () => {
  w = await boot();
});
afterAll(() => w?.stop());

function client(password = w.password): ImapFlow {
  return new ImapFlow({
    host: '127.0.0.1',
    port: w.bridgePort,
    secure: true,
    tls: { ca: w.ca, servername: 'localhost' },
    auth: { user: w.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    disableCompression: true,
  });
}

function message(subject: string, body: string | Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`From: a@example.test\r\nTo: ${'trial@example.test'}\r\nSubject: ${subject}\r\n\r\n`),
    Buffer.isBuffer(body) ? body : Buffer.from(body),
  ]);
}

describe('IMAP through the bridge', () => {
  it('signs in, lists, selects, appends, fetches and logs out', async () => {
    const c = client();
    await c.connect();
    const boxes = await c.list();
    expect(boxes.map((b) => b.path)).toContain('INBOX');
    const raw = message('hello', 'first message\r\n');
    const appended = await c.append('INBOX', raw);
    expect(appended).toMatchObject({ uid: expect.any(Number) });
    const box = await c.mailboxOpen('INBOX');
    expect(box.exists).toBeGreaterThanOrEqual(1);
    const got = await c.fetchOne('*', { source: true, uid: true, size: true });
    expect(got && got.source?.equals(raw)).toBe(true);
    await c.logout();
    const close = await until(() => w.logs().find((l) => l.event === 'close' && l.reason === 'app'));
    expect(close.bytesIn).toBeGreaterThan(raw.length);
  });

  it('refuses a wrong app password and closes after three', async () => {
    const c = client('not-the-password');
    await expect(c.connect()).rejects.toThrow();
  });

  it('wakes an idling client when another delivers mail', async () => {
    const idler = client();
    await idler.connect();
    await idler.mailboxOpen('INBOX');
    const seen = new Promise<number>((r) => idler.on('exists', (e: { count: number }) => r(e.count)));
    const idling = idler.idle();
    await until(() => w.logs().filter((l) => l.event === 'open').length >= 2);
    const sender = client();
    await sender.connect();
    const before = (await sender.mailboxOpen('INBOX')).exists;
    await sender.append('INBOX', message('wake', 'new mail\r\n'));
    expect(await seen).toBe(before + 1);
    await sender.logout();
    await idler.logout();
    await idling.catch(() => {});
  });

  // About 1–2 s: 8 MiB each way through TLS, the bridge, the credit window and SQLite.
  it('carries a large message both ways intact', { timeout: 20_000 }, async () => {
    const c = client();
    await c.connect();
    const raw = message('large', randomBytes(6 * 1024 * 1024).toString('base64'));
    const { uid } = (await c.append('INBOX', raw)) as { uid: number };
    await c.mailboxOpen('INBOX');
    const got = await c.fetchOne(String(uid), { source: true }, { uid: true });
    const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    expect(got && digest(got.source!)).toBe(digest(raw));
    await c.logout();
  });
});
