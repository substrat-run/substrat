/**
 * The inbound contract (src/inbound.ts), held the same way over both hosts: the region bridge into
 * a Durable Object that behaves as if it slept at every `release()`, and workerd's own TLS socket
 * into a Worker's `connect()`, the shape Spectrum calls. The far end is the trial IMAP handler, and
 * the client is a raw TLS socket, so every byte boundary is the test's choice.
 * docs/rfc/region-tcp-bridge.md §14.
 */
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, until, type World } from './harness.js';

let w: World;
beforeAll(async () => {
  w = await boot({}, { sleepOnRelease: true });
});
afterAll(() => w?.stop());

interface Conn {
  sock: tls.TLSSocket;
  text: () => string;
  /** Resolves with everything received once `pattern` has appeared. */
  wait: (pattern: RegExp) => Promise<string>;
  ended: Promise<void>;
}

function open(port: number): Promise<Conn> {
  return new Promise((resolve, reject) => {
    let got = '';
    const sock = tls.connect({ host: '127.0.0.1', port, ca: w.ca, servername: 'localhost', allowHalfOpen: true } as tls.ConnectionOptions);
    const ended = new Promise<void>((r) => sock.once('end', () => r()));
    sock.on('data', (b: Buffer) => (got += b.toString('latin1')));
    sock.once('error', reject);
    sock.once('secureConnect', () =>
      resolve({ sock, text: () => got, wait: (p) => until(() => p.test(got) && got, 5000), ended }),
    );
  });
}

async function login(c: Conn): Promise<void> {
  await c.wait(/^\* OK/);
  c.sock.write(`a1 LOGIN ${w.user} ${w.password}\r\n`);
  await c.wait(/a1 OK/);
}

const hosts = [
  { host: 'the bridge → Durable Object', via: 'bridge', port: () => w.bridgePort, drain: () => fetch(`http://127.0.0.1:${w.adminPort}/drain`, { method: 'POST' }) },
  { host: 'connect() on workerd', via: 'connect', port: () => w.directPort, drain: () => fetch(`http://127.0.0.1:${w.backendPort}/__drain`, { method: 'POST' }) },
] as const;

describe.each(hosts)('the inbound contract over $host', ({ via, port, drain }) => {
  it('calls open first, so the server speaks before the client', async () => {
    const c = await open(port());
    expect(await c.wait(/\r\n/)).toMatch(/^\* OK substrat trial IMAP ready\r\n$/);
    c.sock.destroy();
  });

  it('hands over bytes split anywhere, and keeps unsaved ones while held', async () => {
    const c = await open(port());
    await c.wait(/^\* OK/);
    // One byte per write: each arrives as its own `data` event, with a partial line held between.
    for (const ch of 'a1 CAPABILITY\r\n') {
      c.sock.write(ch);
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(await c.wait(/a1 OK/)).toContain('* CAPABILITY IMAP4rev1');
    c.sock.destroy();
  });

  it('keeps saved state across events, and the client address it was vouched', async () => {
    const c = await open(port());
    await login(c);
    c.sock.write('a2 SELECT INBOX\r\n');
    expect(await c.wait(/a2 OK/)).toMatch(/a2 OK \[READ-WRITE\]/);
    const ok = w.logs().filter((l) => l.event === 'login' && l.outcome === 'ok' && l.via === via);
    expect(ok.at(-1)).toMatchObject({ client: '127.0.0.1', connection: expect.stringMatching(/^[0-9a-f]{32}$/) });
    if (via === 'bridge') {
      // The handler object really was dropped and rebuilt between events.
      const id = ok.at(-1)!.connection;
      expect(w.logs().some((l) => l.event === 'inbound-wake' && l.connection === id)).toBe(true);
    }
    c.sock.destroy();
  });

  it('passes a client half-close to the handler, and the server end reaches the client', async () => {
    const c = await open(port());
    await c.wait(/^\* OK/);
    c.sock.end(); // half-close: we stop writing but keep reading
    await c.ended; // the handler closed in answer, and its side ended
  });

  it('lets the handler end a connection after its last words', async () => {
    const c = await open(port());
    await login(c);
    c.sock.write('a2 LOGOUT\r\n');
    await c.ended;
    expect(c.text()).toMatch(/\* BYE logging out\r\na2 OK LOGOUT completed\r\n$/);
  });
});

// One app, both ways in: a subscription made through one host is woken by a write through the other.
describe('both ways in at once', () => {
  it.each([
    ['connect()', 'the bridge', () => w.directPort, () => w.bridgePort],
    ['the bridge', 'connect()', () => w.bridgePort, () => w.directPort],
  ])('wakes a client idling through %s with mail delivered through %s', async (_a, _b, idlePort, sendPort) => {
    const idler = await open(idlePort());
    await login(idler);
    idler.sock.write('a2 SELECT INBOX\r\na3 IDLE\r\n');
    await idler.wait(/\+ idling/);
    const sender = await open(sendPort());
    await login(sender);
    sender.sock.write('b1 APPEND INBOX {7}\r\n');
    await sender.wait(/\+ Ready/);
    sender.sock.write('hello\r\n\r\n');
    await sender.wait(/b1 OK/);
    expect(await idler.wait(/\+ idling\r\n\* \d+ EXISTS/)).toBeTruthy();
    idler.sock.destroy();
    sender.sock.destroy();
  });
});

// The handler's own parsing, which does not depend on the host: run over one.
describe('the trial IMAP handler', () => {
  it('takes a literal password after a quoted user by position', async () => {
    const c = await open(w.directPort);
    await c.wait(/^\* OK/);
    c.sock.write(`a1 LOGIN "${w.user}" {${Buffer.byteLength(w.password)}}\r\n`);
    await c.wait(/\+ Ready/);
    c.sock.write(`${w.password}\r\n`);
    expect(await c.wait(/a1 (OK|NO)/)).toContain('a1 OK LOGIN completed');
    c.sock.destroy();
  });

  it('refuses a sequence set that is not one, rather than iterating it', async () => {
    const c = await open(w.directPort);
    await login(c);
    c.sock.write('a2 SELECT INBOX\r\na3 FETCH -Infinity:* (UID)\r\na4 NOOP\r\n');
    const text = await c.wait(/a4 OK/);
    expect(text).toContain('a3 BAD invalid sequence set');
    c.sock.destroy();
  });
});

// Last in the file: a drain is for the whole host, and nothing undoes it.
describe.each(hosts)('draining $host', ({ port, drain }) => {
  it('asks the handler to drain, which says goodbye in its own words', async () => {
    const c = await open(port());
    await login(c);
    expect((await drain()).ok).toBe(true);
    await c.ended;
    expect(c.text()).toMatch(/\* BYE server restarting, please reconnect\r\n$/);
  });
});
