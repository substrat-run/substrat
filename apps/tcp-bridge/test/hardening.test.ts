/**
 * What a stranger can reach, through real sockets: the share of the node connections not yet
 * signed in may hold, and the node-wide budget for buffered output. Small numbers, so each is
 * reached in a second; the ratios are the production ones'. docs/rfc/region-tcp-bridge.md §7.
 */
import tls from 'node:tls';
import { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boot, until, type World } from './harness.js';

// Each test has its own bridge, so its counters start at zero and nothing another test left open is read.
let w: World;
const sockets: tls.TLSSocket[] = [];
beforeEach(async () => {
  w = await boot({
    total: 20, // not yet signed in: at most 4 of them
    preAuthShare: 0.2,
    perAddress: 100,
    newPerAddressPerMinute: 1_000_000,
    bufferBudget: 700 * 1024, // two stuck readers' windows fit, three do not
    stallMs: 30_000, // far beyond the test: the budget closes them, not the stall limit
    idleMs: 60_000,
  }, { preAuthMs: 120_000 }); // far beyond the test: only the bridge's making room can close a stranger, never the app's sign-in deadline
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.destroy(); // a failed test leaves nothing behind
  await w?.stop();
});

interface Raw {
  s: tls.TLSSocket;
  text: () => string;
  ended: Promise<void>;
  isClosed: () => boolean;
}

function raw(): Promise<Raw> {
  return new Promise((resolve, reject) => {
    let buf = '';
    let closed = false;
    let ended!: () => void;
    const endedP = new Promise<void>((r) => (ended = r));
    const s = tls.connect({ host: '127.0.0.1', port: w.bridgePort, ca: w.ca, servername: 'localhost' }, () =>
      resolve({ s, text: () => buf, ended: endedP, isClosed: () => closed }),
    );
    sockets.push(s);
    s.on('data', (d) => (buf += d.toString()));
    s.on('close', () => ((closed = true), ended()));
    s.on('error', reject);
  });
}

async function health(): Promise<{ unknownFrames: number; open: number; notSignedIn: number; buffered: number; bufferEvicted: number; preAuthMadeRoom: number; preAuthRefused: number; freePlaces: number }> {
  return (await (await fetch(`http://127.0.0.1:${w.adminPort}/health`)).json()) as never;
}

/** `until` for a condition read from the bridge's /health, which is asynchronous. */
async function healthUntil(ok: (h: Awaited<ReturnType<typeof health>>) => boolean, ms = 5000): Promise<void> {
  for (const end = Date.now() + ms; !ok(await health()); await new Promise((r) => setTimeout(r, 20)))
    if (Date.now() > end) throw new Error(`timed out waiting for /health: ${JSON.stringify(await health())}`);
}

const refused = (reason: string) => w.logs().filter((l) => l.event === 'refused' && l.reason === reason).length;
const closes = (reason: string) => w.logs().filter((l) => l.event === 'close' && l.reason === reason).length;

describe('connections not yet signed in', () => {
  it('show every place free before the first connection', { timeout: 30_000 }, async () => {
    expect((await health()).freePlaces).toBe(4); // the share: 20 x 0.2
  });

  it('hold at most their share of the node, and a newcomer from the source holding most is refused', { timeout: 30_000 }, async () => {
    const signedIn = await raw();
    signedIn.s.write(`a LOGIN "${w.user}" "${w.password}"\r\n`);
    await until(() => signedIn.text().includes('a OK'));
    expect((await health()).notSignedIn).toBe(0); // signed in: not counted in the share

    // One at a time: 'the oldest' is by admission order, which parallel connects do not fix.
    const strangers: Raw[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await raw();
      await until(() => c.text().startsWith('* OK'));
      strangers.push(c);
    }
    expect((await health()).notSignedIn).toBe(4);
    // The share is full of strangers, all from this one address: it holds most, so a fifth from it is
    // refused (closing its own oldest would only end a connection about to sign in), and no one is closed.
    // A newcomer from another source closing the oldest of the biggest is held by test/admission.test.ts.
    const fifth = await raw().catch(() => undefined);
    if (fifth) await fifth.ended;
    await healthUntil((h) => h.preAuthRefused === 1);
    expect(strangers.map((c) => c.isClosed())).toEqual([false, false, false, false]); // no one was closed
    expect((await health()).notSignedIn).toBe(4);
    expect(refused('pre-auth')).toBe(1);

    // The signed-in connection is unharmed, and the node still has 15 more places for others.
    signedIn.s.write('b NOOP\r\n'); // the signed-in connection was never the one closed
    await until(() => signedIn.text().includes('b OK'));
  });
});

describe('buffered output', () => {
  // About 10 s: 16 MiB has to be appended, then the readers' kernel buffers have to fill.
  it('closes the slowest readers when the node holds more than its budget, and no one else', { timeout: 40_000 }, async () => {
    const im = new ImapFlow({
      host: '127.0.0.1', port: w.bridgePort, secure: true, tls: { ca: w.ca, servername: 'localhost' },
      auth: { user: w.user, pass: w.password }, logger: false, disableAutoIdle: true,
    });
    await im.connect();
    const { uid } = (await im.append('INBOX', Buffer.alloc(16 * 1024 * 1024, 'x'))) as { uid: number };
    await im.logout();

    const healthy = await raw();
    healthy.s.write(`a LOGIN "${w.user}" "${w.password}"\r\n`);
    await until(() => healthy.text().includes('a OK'));

    const readers: Raw[] = [];
    for (let i = 0; i < 5; i++) {
      const c = await raw();
      c.s.write(`a LOGIN "${w.user}" "${w.password}"\r\nb SELECT INBOX\r\n${Array.from({ length: 8 }, (_, i) => `f${i} UID FETCH ${uid} BODY[]\r\n`).join('')}`);
      await until(() => c.text().includes('BODY[] {'));
      c.s.pause(); // never read again: the kernel's buffers fill, then the bridge's
      readers.push(c);
    }

    await healthUntil((h) => h.bufferEvicted >= 2, 30_000);
    const h = await health();
    expect(h.buffered).toBeLessThanOrEqual(700 * 1024);
    await until(() => closes('budget') >= 2); // each closes at its own next tick, within a second
    expect(closes('protocol')).toBe(0);

    // The connection that was not stuck still answers.
    healthy.s.write('z NOOP\r\n');
    await until(() => healthy.text().includes('z OK'));
    for (const c of [healthy, ...readers]) c.s.destroy();
    // Everything closed, the node counts nothing as buffered: a connection that ends gives its bytes back.
    await healthUntil((h) => h.open === 0 && h.buffered === 0, 15_000);
  });
});

describe('a frame this bridge does not know', () => {
  it('is ignored and counted, and the connection stays open', { timeout: 30_000 }, async () => {
    const c = await raw();
    c.s.write(`a LOGIN "${w.user}" "${w.password}"\r\n`);
    await until(() => c.text().includes('a OK'));
    const id = (w.logs().filter((l) => l.event === 'login' && l.outcome === 'ok').at(-1) as { connection: string }).connection;
    const before = (await health()).unknownFrames;
    const res = await fetch(`http://127.0.0.1:${w.backendPort}/__frame?connection=${id}&text=${encodeURIComponent('{"t":"x"}')}`, { method: 'POST' });
    expect(res.status).toBe(200);
    await healthUntil((h) => h.unknownFrames === before + 1);
    c.s.write('b NOOP\r\n');
    await until(() => c.text().includes('b OK'));
    expect(closes('protocol')).toBe(0);
  });
});

describe('a clean close', () => {
  // The app ends the connection after LOGOUT while a slow client has not read what was queued:
  // every byte, and the reply, must reach it before the FIN.
  it('delivers everything queued to a slow reader, then the LOGOUT reply', { timeout: 30_000 }, async () => {
    const size = 4 * 1024 * 1024;
    const im = new ImapFlow({
      host: '127.0.0.1', port: w.bridgePort, secure: true, tls: { ca: w.ca, servername: 'localhost' },
      auth: { user: w.user, pass: w.password }, logger: false, disableAutoIdle: true,
    });
    await im.connect();
    const { uid } = (await im.append('INBOX', Buffer.alloc(size, 'y'))) as { uid: number };
    await im.logout();

    for (let run = 0; run < 2; run++) {
      const c = await raw();
      let got = 0;
      // A reader slower than the app: one read, a pause, the next, so what the app finishes sending is still queued when it closes.
      c.s.on('data', (d: Buffer) => {
        got += d.length;
        c.s.pause();
        setTimeout(() => c.s.resume(), 4);
      });
      c.s.write(`a LOGIN "${w.user}" "${w.password}"\r\nb SELECT INBOX\r\nc UID FETCH ${uid} BODY[]\r\nd LOGOUT\r\n`);
      await c.ended;
      expect(c.text().includes('d OK LOGOUT completed')).toBe(true);
      expect(got).toBeGreaterThan(size);
    }
  });
});
