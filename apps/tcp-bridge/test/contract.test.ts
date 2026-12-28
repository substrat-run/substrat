/**
 * The inbound contract (@substrat-run/inbound-connection, src/inbound.ts), held the same way over both hosts: the region bridge into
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
  w = await boot({}, { sleepOnRelease: true, preAuthMs: 1000, literalMs: 1000 });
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

describe.each(hosts)('the inbound contract over $host', ({ via, port }) => {
  it('tells the handler once that the connection ended, whoever ended it', async () => {
    const c = await open(port());
    await login(c);
    const id = (w.logs().filter((l) => l.event === 'login' && l.outcome === 'ok').at(-1) as { connection: string }).connection;
    c.sock.destroy();
    await until(() => w.logs().some((l) => l.event === 'handler-closed' && l.connection === id));
    await new Promise((r) => setTimeout(r, 400)); // a second call, if one were coming, would be here
    expect(w.logs().filter((l) => l.event === 'handler-closed' && l.connection === id)).toHaveLength(1);
  });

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
    const ok = w.logs().filter((l) => l.event === 'login' && l.outcome === 'ok');
    expect(ok.at(-1)).toMatchObject({ client: '127.0.0.1', connection: expect.stringMatching(/^[0-9a-f]{32}$/) });
    if (via === 'bridge') {
      // The handler object really was dropped and rebuilt between events.
      const id = ok.at(-1)!.connection;
      expect(w.logs().some((l) => l.event === 'inbound-wake' && l.connection === id)).toBe(true);
    }
    c.sock.destroy();
  });

  // About 1 s: this world's sign-in deadline.
  it('closes a connection that has not signed in by its deadline', async () => {
    const c = await open(port());
    await c.wait(/^\* OK/);
    await c.ended;
    expect(c.text()).toMatch(/\* BYE timed out\r\n$/);
  });

  // About 1 s: this world's literal deadline.
  it('closes a literal that stops arriving', async () => {
    const c = await open(port());
    await login(c);
    c.sock.write('a2 APPEND INBOX {100}\r\n');
    await c.wait(/\+ Ready/);
    c.sock.write('0123456789');
    await c.ended;
    expect(c.text()).toMatch(/\* BYE timed out\r\n$/);
  });

  // About 1 s: this world's literal deadline, which a byte every 200 ms must not keep pushing back.
  it('closes a literal trickling in a byte at a time', async () => {
    const c = await open(port());
    await login(c);
    c.sock.write('a2 APPEND INBOX {100}\r\n');
    await c.wait(/\+ Ready/);
    const trickle = setInterval(() => c.sock.writable && c.sock.write('x'), 200);
    try {
      await Promise.race([c.ended, new Promise((_, no) => setTimeout(() => no(new Error('still open after 4 s')), 4000))]);
    } finally {
      clearInterval(trickle);
    }
    expect(c.text()).toMatch(/\* BYE timed out\r\n$/);
  });

  it('refuses a literal before sign-in that is larger than a sign-in needs', async () => {
    const c = await open(port());
    await c.wait(/^\* OK/);
    c.sock.write('a1 LOGIN {2000}\r\n');
    await c.ended;
    expect(c.text()).toContain('a1 NO [TOOBIG]');
    expect(c.text()).not.toContain('+ Ready');
  });

  it('refuses chained literals before sign-in once their total is larger than a sign-in needs', async () => {
    const c = await open(port());
    await c.wait(/^\* OK/);
    c.sock.write('a1 LOGIN {600}\r\n');
    await c.wait(/\+ Ready/);
    c.sock.write(`${'u'.repeat(600)} {600}\r\n`);
    await c.ended;
    expect(c.text()).toMatch(/\* BYE literal too large\r\n$/);
    expect(c.text().match(/\+ Ready/g)).toHaveLength(1);
  });

  // About 2 s: a 3 MiB message in, then 16 MiB offered while its FETCH is blocked.
  it('takes no more from a client while the handler is blocked writing to it', { timeout: 20_000 }, async () => {
    const c = await open(port());
    await login(c);
    const body = Buffer.alloc(3 * 1024 * 1024, 'x');
    c.sock.write(`a2 APPEND INBOX {${body.length}}\r\n`);
    await c.wait(/\+ Ready/);
    c.sock.write(Buffer.concat([body, Buffer.from('\r\n')]));
    const uid = /APPENDUID 1 (\d+)/.exec(await c.wait(/a2 OK/))![1];
    c.sock.write(`a3 SELECT INBOX\r\na4 UID FETCH ${uid} BODY[]\r\n`);
    await c.wait(/BODY\[\] \{/);
    c.sock.pause(); // the FETCH can no longer finish, so the handler waits on its writes
    const offered = Buffer.from('a5 NOOP\r\n'.repeat(Math.ceil((16 * 1024 * 1024) / 9)));
    c.sock.write(offered);
    await new Promise((r) => setTimeout(r, 1000));
    // Held back at the client: at most the window and the kernel's buffers went anywhere.
    expect(c.sock.writableLength).toBeGreaterThan(offered.length / 2);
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

// Only the bridge's host can be evicted: a connect() invocation lives as long as its connection.
describe('the bridge host after an eviction', () => {
  // About 1 s: this world's sign-in deadline, which the eviction must not cancel.
  it('still closes a connection that has not signed in by its deadline', async () => {
    const c = await open(w.bridgePort);
    await c.wait(/^\* OK/);
    const id = w.logs().filter((l) => l.event === 'open' && l.listener).at(-1)!.connection as string;
    expect((await fetch(`http://127.0.0.1:${w.backendPort}/__evict?connection=${id}`, { method: 'POST' })).ok).toBe(true);
    await c.ended;
    expect(c.text()).toMatch(/\* BYE timed out\r\n$/);
    expect(w.logs().some((l) => l.event === 'inbound-close' && l.reason === 'timeout' && l.connection === id)).toBe(true);
  });

  it('closes a connection whose handler held unsaved bytes, rather than parse the rest as commands', async () => {
    const c = await open(w.bridgePort);
    await login(c);
    const id = w.logs().filter((l) => l.event === 'login' && l.outcome === 'ok').at(-1)!.connection as string;
    c.sock.write('a2 APPEND INBOX {100}\r\n');
    await c.wait(/\+ Ready/);
    c.sock.write('0123456789'); // held: a literal in flight
    await new Promise((r) => setTimeout(r, 200));
    expect((await fetch(`http://127.0.0.1:${w.backendPort}/__evict?connection=${id}`, { method: 'POST' })).ok).toBe(true);
    c.sock.write(`${'y'.repeat(88)}\r\n`);
    await c.ended;
    expect(c.text()).not.toContain('BAD');
    expect(w.logs().some((l) => l.event === 'inbound-close' && l.reason === 'state lost' && l.connection === id)).toBe(true);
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
