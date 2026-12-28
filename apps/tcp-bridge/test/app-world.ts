/**
 * The bridge in front of an app played from node over raw WebSocket frames, so a test decides what
 * the app does with a close (answer, answer late, never, keep sending) and sees the app's side of
 * the connection end. No mail protocol: the app sends and credits bytes as the test says.
 */
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, openSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import tls from 'node:tls';
import type { Limits } from '../src/config.js';
import { writeBridge } from '../scripts/config.js';
import { freePort } from './harness.js';

const WORKERD = join(dirname(createRequire(import.meta.url).resolve('workerd/package.json')), 'bin', 'workerd');
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What the app does when the bridge closes the WebSocket. */
export type Answer = 'answer' | 'never' | 'late' | 'flood';

/** The app's end of one connection. */
export class AppConn {
  credit = 256 * 1024;
  closedByBridge = false;
  socketClosed: Promise<void>;
  streaming = false;
  closeOnEof = false;
  readonly createdAt = performance.now();
  private buf = Buffer.alloc(0);
  constructor(readonly s: net.Socket, private readonly answer: Answer) {
    // The end of the connection from the bridge's side: a FIN, a reset or a close. The app itself never ends it unless the test says so.
    this.socketClosed = new Promise((r) => {
      for (const e of ['end', 'close', 'error']) s.once(e, () => r());
    });
    s.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.parse();
    });
    s.on('error', () => {});
  }
  private frame(op: number, p: Buffer) {
    if (this.s.destroyed || !this.s.writable) return;
    const n = p.length;
    const h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    this.s.write(Buffer.concat([h, p]));
  }
  /** Bytes the app has sent as data. */
  sent = 0;
  data(n: number) {
    this.sent += n;
    this.credit -= n;
    this.frame(2, Buffer.alloc(n, 0x61));
  }
  text(o: unknown) {
    this.frame(1, Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));
  }
  pump() {
    while (this.streaming && this.credit >= 32768) this.data(32768);
  }
  /** A close frame with no status code (read as 1005). */
  closeNoCode() {
    this.frame(8, Buffer.alloc(0));
  }
  close(code = 1000) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    this.frame(8, b);
  }
  private parse() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let n = b[1]! & 127;
      let o = 2;
      if (n === 126) {
        if (b.length < 4) return;
        n = b.readUInt16BE(2);
        o = 4;
      } else if (n === 127) {
        if (b.length < 10) return;
        n = Number(b.readBigUInt64BE(2));
        o = 10;
      }
      const mask = b[1]! & 128 ? b.subarray(o, o + 4) : null;
      if (mask) o += 4;
      if (b.length < o + n) return;
      const p = Buffer.from(b.subarray(o, o + n));
      if (mask) for (let i = 0; i < n; i++) p[i]! ^= mask[i & 3]!;
      this.buf = b.subarray(o + n);
      this.on(b[0]! & 15, p);
    }
  }
  private on(op: number, p: Buffer) {
    if (op === 1) {
      const c = JSON.parse(p.toString());
      if (c.t === 'credit') {
        this.credit += c.n;
        this.pump();
      }
      if (c.t === 'eof' && this.closeOnEof) this.close();
    }
    if (op === 2) this.text({ t: 'credit', n: p.length });
    if (op === 8 && !this.closedByBridge) {
      this.closedByBridge = true;
      this.streaming = false;
      if (this.answer === 'answer') {
        this.close();
        this.s.end();
      }
      if (this.answer === 'late') setTimeout(() => { this.close(); this.s.end(); }, 1500);
      if (this.answer === 'flood') {
        const t = setInterval(() => (this.s.destroyed ? clearInterval(t) : this.frame(2, Buffer.alloc(1024))), 5);
      }
    }
  }
}

export interface ClientConn {
  c: tls.TLSSocket;
  raw: net.Socket;
  app: AppConn;
  port: number;
  /** Resolves when the client sees the connection end, by FIN, close or reset. */
  ended: Promise<void>;
  /** Bytes the client has read so far. */
  got: () => number;
  /** How the client saw the end: `clean` is a TLS close (a finished delivery), `cut` an end without one, `none` not yet. */
  end: () => 'clean' | 'cut' | 'none';
}

export async function appWorld(limits: Partial<Limits>, answer: Answer, opts: { signIn?: 'required' | 'none'; ipv6?: boolean; inspectorPort?: number; logFile?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-app-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const conns = new Map<number, AppConn>(); // by the client's own port
  const waiting = new Map<number, (a: AppConn) => void>();
  const app = http.createServer();
  app.on('upgrade', (req, s) => {
    const key = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    const a = new AppConn(s as net.Socket, answer);
    const port = Number(String(req.headers['x-bridge-client']).split(':').pop());
    conns.set(port, a);
    waiting.get(port)?.(a);
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  const appPort = (app.address() as net.AddressInfo).port;
  const [pa, pb, pc, admin] = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  const capnp = writeBridge(join(dir, 'b'), {
    tcp: [`127.0.0.1:${pa}`, `127.0.0.1:${pb}`, ...(opts.ipv6 ? [`[::1]:${pc}`] : [])],
    admin: `127.0.0.1:${admin}`,
    certPath: join(dir, 'c.pem'),
    keyPath: join(dir, 'k.pem'),
    signingJwk: JSON.stringify(generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })),
    allowPrivateNetwork: true,
    config: {
      node: 't',
      keyId: 'k',
      listeners: Object.fromEntries([[pa, 'app-a'], [pb, 'app-b'], ...(opts.ipv6 ? [[pc, 'app-c']] : [])].map(([p, name]) => [String(p), { name: name as string, target: `http://127.0.0.1:${appPort}/x`, signInSignal: opts.signIn ?? 'none' }])),
      allowedTargetHosts: ['127.0.0.1'],
      allowLoopbackHttp: true,
      limits,
    },
  });
  const bridge: ChildProcess = spawn(WORKERD, ['serve', ...(opts.inspectorPort ? [`--inspector-addr=127.0.0.1:${opts.inspectorPort}`] : []), capnp, '--verbose'], { stdio: opts.logFile ? ['ignore', openSync(opts.logFile, 'w'), openSync(opts.logFile, 'a')] : 'ignore' });
  const health = async () => (await (await fetch(`http://127.0.0.1:${admin}/health`)).json()) as { open: number; buffered: number; freePlaces: number };
  for (let i = 0; ; i++) {
    try {
      await health();
      break;
    } catch {
      if (i > 100) throw new Error('bridge did not start');
      await sleep(50);
    }
  }
  const connect = async (which: boolean | 'six' = false): Promise<ClientConn> => {
    const start = performance.now();
    const raw = net.connect(which === 'six' ? { port: pc, host: '::1' } : { port: which ? pb : pa, host: '127.0.0.1' });
    raw.on('error', () => {});
    await new Promise<void>((r, j) => {
      raw.once('connect', () => r());
      raw.once('error', j);
    });
    // The client reads the wire through a tap, so it can tell a TLS close (an alert as the last record) from a cut.
    const records: number[] = [];
    let pending = Buffer.alloc(0);
    let rawEnded = false;
    const wire = new Duplex({
      highWaterMark: 16384,
      allowHalfOpen: false,
      read() {
        raw.resume();
      },
      write(chunk, _e, cb) {
        raw.write(chunk, cb);
      },
      final(cb) {
        raw.end(cb);
      },
    });
    wire.on('close', () => raw.destroy());
    raw.pause();
    raw.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt16BE(3)) {
        records.push(pending[0]!);
        pending = pending.subarray(5 + pending.readUInt16BE(3));
      }
      if (!wire.push(chunk)) raw.pause();
    });
    raw.on('end', () => {
      rawEnded = true;
      wire.push(null);
    });
    raw.on('close', () => (rawEnded = true));
    // TLS 1.2: its records are visible, and the last one of a clean end is the close alert. In 1.3 they are all encrypted data.
    const c = tls.connect({ socket: wire, rejectUnauthorized: false, maxVersion: 'TLSv1.2' });
    c.on('error', () => {});
    // The end is seen when both the TLS socket and the connection under it have closed.
    const ended = Promise.all([new Promise<void>((r) => c.once('close', () => r())), new Promise<void>((r) => raw.once('close', () => r()))]).then(() => {});
    let got = 0;
    c.on('data', (d) => (got += d.length));
    await new Promise<void>((r, j) => {
      c.once('secureConnect', () => r());
      c.once('close', () => j(new Error('refused')));
    });
    const port = raw.localPort!;
    // A client port is reused after a while: only a connection made since this one began is this one's.
    const known = conns.get(port);
    const a =
      (known && known.createdAt >= start ? known : undefined) ??
      (await new Promise<AppConn>((r, j) => {
        waiting.set(port, r);
        c.once('close', () => j(new Error('refused')));
        setTimeout(() => j(new Error('no upgrade in 5 s')), 5000).unref();
      }));
    return { c, raw, app: a, port, ended, got: () => got, end: () => (records.at(-1) === 21 ? 'clean' : rawEnded ? 'cut' : 'none') };
  };
  /** The client ports whose connection the bridge process still holds a descriptor for (lsof: macOS and Linux alike). */
  const held = () =>
    new Promise<Set<number>>((resolve, reject) =>
      execFile('lsof', ['-nP', '-a', '-p', String(bridge.pid), '-iTCP', '-Fn'], (e, out) => {
        if (e && (e as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('lsof is needed to see the bridge\'s descriptors'));
        resolve(new Set([...String(out).matchAll(/->(?:127\.0\.0\.1|\[::1\]):(\d+)/g)].map((m) => Number(m[1]))));
      }),
    );
  return {
    connect,
    health,
    held,
    adminPort: admin,
    stop: async () => {
      bridge.kill('SIGKILL');
      app.closeAllConnections();
      for (const a of conns.values()) a.s.destroy();
      app.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type AppWorld = Awaited<ReturnType<typeof appWorld>>;

/** The client stops reading and the app sends until its credit is used up: a write is hanging in the bridge. */
export async function stick(x: ClientConn): Promise<void> {
  x.c.pause();
  x.app.streaming = true;
  x.app.pump();
  let last = -1;
  for (let i = 0; i < 20; i++) {
    await sleep(300);
    if (x.app.credit === last) return;
    last = x.app.credit;
  }
}
