/**
 * The IMAP trial app (apps/imap-trial) as a pushed app is reached: its one route behind the real bridge,
 * two real workerd processes, a real IMAP library over TLS. Off, wrong route, no upgrade and a refused
 * signature are the statuses the app answers; then what a client can do, and the limits.
 */
import { request } from 'node:http';
import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, type World } from './harness.js';

let on: World;
let off: World;
beforeAll(async () => {
  [on, off] = await Promise.all([boot({}, { imapTrial: {} }), boot({}, { imapTrial: { IMAP_PASSWORD_SHA256: undefined } })]);
});
afterAll(() => Promise.all([on?.stop(), off?.stop()]));

const client = (w: World, pass = w.password) =>
  new ImapFlow({ host: '127.0.0.1', port: w.bridgePort, secure: true, tls: { ca: w.ca, servername: 'localhost' }, auth: { user: w.user, pass }, logger: false, disableCompression: true });

/** A bare request, since `fetch` will not send an `upgrade` header. Answers the status. */
const get = (w: World, path = new URL(w.target).pathname, headers: Record<string, string> = {}, method = 'GET') =>
  new Promise<number>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port: w.backendPort, path, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    r.once('error', reject);
    r.end();
  });

describe('the route', () => {
  it('answers 404 to everything while a setting is missing, here the password hash, and no client gets in', async () => {
    expect(await get(off, undefined, { upgrade: 'websocket' })).toBe(404);
    await expect(client(off).connect()).rejects.toThrow();
  });

  it('is one GET at one exact URL: 404 elsewhere, 426 without an upgrade, 403 for a signature it refuses', async () => {
    expect(await get(on, '/elsewhere', { upgrade: 'websocket' })).toBe(404);
    expect(await get(on, `${new URL(on.target).pathname}?x=1`, { upgrade: 'websocket' })).toBe(404);
    expect(await get(on, undefined, { upgrade: 'websocket' }, 'POST')).toBe(404);
    expect(await get(on)).toBe(426);
    expect(await get(on, undefined, { upgrade: 'websocket', connection: 'Upgrade' })).toBe(403);
  });
});

describe('a mail client through the bridge', () => {
  it('signs in, reads the five messages read-only, waits in IDLE and still reads', async () => {
    const c = client(on);
    await c.connect();
    expect(c.capabilities.has('IDLE')).toBe(true);
    expect(await c.mailboxOpen('INBOX')).toMatchObject({ exists: 5, readOnly: true });
    expect(await c.search({ seen: false }, { uid: true })).toEqual([2, 3, 4, 5]);
    const subjects: string[] = [];
    for await (const m of c.fetch('1:5', { envelope: true })) subjects.push(m.envelope!.subject!);
    expect(subjects).toContain('Välkommen – ¡Hola! 你好');
    await new Promise((r) => setTimeout(r, 1200)); // the client idles by itself once nothing is asked
    const big = await c.download('5');
    let n = 0;
    for await (const chunk of big.content) n += chunk.length;
    expect(n).toBeGreaterThan(900_000);
    expect(await c.messageFlagsAdd('1', ['\\Deleted'])).toBe(false);
    await c.logout();
  });

  it('is refused with a wrong password, and five open sessions are the most', async () => {
    await expect(client(on, 'wrong').connect()).rejects.toThrow();
    const open: ImapFlow[] = [];
    for (let i = 0; i < 5; i++) {
      const c = client(on);
      await c.connect();
      open.push(c);
    }
    await expect(client(on).connect()).rejects.toThrow();
    await open.pop()!.logout();
    const again = client(on);
    await again.connect();
    await again.logout();
    for (const c of open) await c.logout();
  });
});
