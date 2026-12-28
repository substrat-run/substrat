/**
 * The bridge's own promises, over real sockets: who may open the app's WebSocket, the limits,
 * half-close, a client that stops reading, and a drained restart. docs/rfc/region-tcp-bridge.md.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import http from 'node:http';
import tls from 'node:tls';
import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importSigningKey, signClaim, type Claim } from '../src/wire.js';
import { boot, until, type World } from './harness.js';

let w: World;
beforeAll(async () => {
  // Small numbers, so each limit is reached in milliseconds; the ratios are the production ones'.
  // The rate is limits.test's: a refill this fast keeps the burst of 3 (perAddress) from binding here.
  w = await boot({ perAddress: 3, newPerAddressPerMinute: 60_000, idleMs: 800, stallMs: 600, pingMs: 150, upgradeMs: 300 });
});
afterAll(() => w?.stop());

/** Sends an upgrade straight to the backend, as someone other than the bridge might. */
function upgrade(headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(w.target, {
      headers: {
        ...headers,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('upgrade', (res, sock) => {
      sock.destroy();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
}

async function signed(over: Partial<Claim> = {}, jwk: JsonWebKey = w.signingJwk) {
  const claim: Claim = {
    keyId: w.keyId,
    timestamp: Date.now(),
    connection: randomBytes(16).toString('hex'),
    listener: 'imap-test',
    target: w.target,
    client: '192.0.2.10:40000',
    ...over,
  };
  return signClaim(claim, await importSigningKey(jwk));
}

interface Raw {
  s: tls.TLSSocket;
  text: () => string;
  ended: Promise<void>;
}

function raw(): Promise<Raw> {
  return new Promise((resolve, reject) => {
    let buf = '';
    let ended!: () => void;
    const endedP = new Promise<void>((r) => (ended = r));
    const s = tls.connect({ host: '127.0.0.1', port: w.bridgePort, ca: w.ca, servername: 'localhost' }, () =>
      resolve({ s, text: () => buf, ended: endedP }),
    );
    s.on('data', (d) => (buf += d.toString()));
    s.on('close', () => ended());
    s.on('error', reject);
  });
}

const closes = (reason: string) => w.logs().filter((l) => l.event === 'close' && l.reason === reason).length;

describe('who may open the app WebSocket', () => {
  it('admits the bridge once and refuses a replay of the same connection', async () => {
    const h = await signed();
    expect(await upgrade(h)).toBe(101);
    expect(await upgrade(h)).toBe(409);
  });

  it.each([
    ['no signature', async () => ({})],
    ['a stale timestamp', () => signed({ timestamp: Date.now() - 120_000 })],
    ['another key', () => signed({}, generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }) as JsonWebKey)],
    ['a different target', () => signed({ target: 'https://elsewhere.example/__tcp/imap' })],
  ])('refuses %s', async (_, make) => {
    expect(await upgrade((await make()) as Record<string, string>)).toBe(403);
  });

  it('refuses a timestamp written in any form but plain digits', async () => {
    const h = await signed();
    h['x-bridge-timestamp'] = ` ${Number(h['x-bridge-timestamp']).toExponential()}`; // the same number, signed as digits
    expect(await upgrade(h)).toBe(403);
  });

  it('refuses a client address the signature does not cover', async () => {
    const h = await signed();
    h['x-bridge-client'] = '203.0.113.9:1';
    expect(await upgrade(h)).toBe(403);
  });
});

describe('a connection', () => {
  it('ends with the client half-closing after LOGOUT, outliving the upgrade limit and pings', async () => {
    const c = await raw();
    await until(() => c.text().includes('* OK'));
    await new Promise((r) => setTimeout(r, 450)); // past the upgrade limit, through two pings
    c.s.end('a LOGOUT\r\n');
    await c.ended;
    expect(c.text()).toMatch(/\* BYE[^\r]*\r\na OK LOGOUT completed\r\n$/);
  });

  // About 1.4 s: the idle limit (800 ms) plus the check interval (600 ms), which is the thing under test.
  // It is judged on this connection's own close, not on a count of every idle close in the file. The
  // upgrade has its own limit (300 ms here, kept short for the test before this one), and a busy runner can
  // cut a healthy connection's upgrade with it: the bridge then closes at once as 'error', which says
  // nothing about idleness. That one named transient is absorbed here, by opening again (three tries in
  // all); a connection that was greeted and then closed for any reason but idleness still fails, and says which.
  it('is closed when both directions stay silent past the idle limit', async () => {
    for (let attempt = 1; ; attempt += 1) {
      const known = new Set(w.logs().map((l) => l.connection));
      const c = await raw();
      await c.ended;
      // This attempt's own close is read before anything is decided, so a cut connection's id is logged
      // (it has no 'open' line to put it there) before the next attempt takes its snapshot.
      const closed = await until(() => w.logs().find((l) => l.event === 'close' && !known.has(l.connection)));
      if (!c.text().includes('* OK') && attempt < 3) continue; // ended before the app greeted it: the upgrade was cut, not idleness
      expect(c.text(), 'the app greeted the connection').toContain('* OK');
      const why = w.logs().filter((l) => l.connection === closed.connection && l.event === 'error').map((l) => l.error);
      expect(closed.reason, `closed after the greeting: ${why.join('; ')}`).toBe('idle');
      return;
    }
  });

  // About 1.2 s: 16 MiB has to be appended first, and asked for four times over: loopback buffers can take a lot.
  it('is closed when the client stops reading', { timeout: 15_000 }, async () => {
    const before = closes('stall');
    const im = new ImapFlow({
      host: '127.0.0.1', port: w.bridgePort, secure: true, tls: { ca: w.ca, servername: 'localhost' },
      auth: { user: w.user, pass: w.password }, logger: false, disableAutoIdle: true,
    });
    await im.connect();
    const { uid } = (await im.append('INBOX', Buffer.alloc(16 * 1024 * 1024, 'x'))) as { uid: number };
    await im.logout();
    const c = await raw();
    c.s.write(`a LOGIN "${w.user}" "${w.password}"\r\nb SELECT INBOX\r\n${[1, 2, 3, 4].map((i) => `f${i} UID FETCH ${uid} BODY[]\r\n`).join('')}`);  // four, so the kernel's buffers cannot hold it all
    await until(() => c.text().includes('BODY[] {'));
    c.s.pause(); // never read again: the kernel buffers fill, the bridge's write stalls
    await until(() => closes('stall') > before, 10_000);
    // The app was held to the window throughout; overrunning it would have closed as 'protocol'.
    expect(closes('protocol')).toBe(0);
    c.s.destroy();
  });
});

/** Waits for the bridge's own count of open connections, not the cumulative log, to reach zero. */
async function noneOpen(): Promise<void> {
  for (const end = Date.now() + 5000; ; await new Promise((r) => setTimeout(r, 20))) {
    const h = (await (await fetch(`http://127.0.0.1:${w.adminPort}/health`)).json()) as { open: number };
    if (h.open === 0) return;
    if (Date.now() > end) throw new Error('connections never closed');
  }
}

describe('limits and drain', () => {
  it('refuses a fourth connection from one address', async () => {
    // The tests before close their connections without waiting for the bridge to release them.
    await noneOpen();
    const held = await Promise.all([raw(), raw(), raw()]);
    // A connection that never greets is told with the bridge's own lines: which was refused, which was late.
    for (const h of held) await until(() => h.text().includes('* OK')).catch((e) => {
      console.error(`no greeting; bridge lines:\n${w.logs().map((l) => JSON.stringify(l)).join('\n')}`);
      throw e;
    });
    const fourth = await raw();
    await fourth.ended;
    expect(fourth.text()).toBe('');
    expect(w.logs().some((l) => l.event === 'refused' && l.reason === 'per-address')).toBe(true);
    for (const h of held) h.s.destroy();
    await noneOpen(); // the next test needs this address's slots back
  });

  it('on drain, asks the app to say BYE to open clients and refuses new ones', async () => {
    const c = await raw();
    await until(() => c.text().includes('* OK'));
    const res = await fetch(`http://127.0.0.1:${w.adminPort}/drain`, { method: 'POST' });
    expect(res.status).toBe(200);
    await c.ended;
    expect(c.text()).toContain('* BYE server restarting');
    const late = await raw();
    await late.ended;
    expect(late.text()).toBe('');
    expect(w.logs().some((l) => l.event === 'refused' && l.reason === 'draining')).toBe(true);
  });
});
